#!/usr/bin/env python3
"""
Builds a standalone 64-bit Windows GUI launcher executable (`KhmerDub Studio Pro.exe`)
with multi-resolution app icons embedded in PE `.rsrc` (`RT_GROUP_ICON` + `RT_ICON`)
and packages it cleanly into a `.zip` archive.
"""
import os
import re
import struct
import subprocess
import sys
import tempfile
import zipfile


def align_up(value: int, alignment: int) -> int:
    return (value + alignment - 1) & ~(alignment - 1)


def pad_to(data: bytes, alignment: int) -> bytes:
    rem = len(data) % alignment
    return data if rem == 0 else data + b"\x00" * (alignment - rem)


def encode_utf16(s: str) -> bytes:
    return (s + "\x00").encode("utf-16-le")


def parse_ico_frames(ico_bytes: bytes):
    reserved, img_type, count = struct.unpack_from("<HHH", ico_bytes, 0)
    if reserved != 0 or img_type != 1 or count < 1:
        raise ValueError("Invalid ICO header")
    frames = []
    for i in range(count):
        w, h, cc, res, planes, bpp, size, offset = struct.unpack_from(
            "<BBBBHHII", ico_bytes, 6 + i * 16
        )
        payload = ico_bytes[offset : offset + size]
        if len(payload) != size:
            raise ValueError("Truncated ICO frame")
        frames.append((w, h, cc, res, planes or 1, bpp or 32, payload))
    return frames


def build_rsrc_section(rsrc_rva: int, ico_bytes: bytes) -> bytes:
    frames = parse_ico_frames(ico_bytes)
    n_icons = len(frames)

    # RT_GROUP_ICON (type 14) binary payload: GRPICONDIR + n * GRPICONDIRENTRY (14 bytes each)
    grp_data = bytearray(struct.pack("<HHH", 0, 1, n_icons))
    for idx, (w, h, cc, _res, planes, bpp, payload) in enumerate(frames, start=1):
        grp_data.extend(
            struct.pack(
                "<BBBBHHIH",
                w,
                h,
                cc,
                0,
                planes,
                bpp,
                len(payload),
                idx,
            )
        )

    # Resource directory tree:
    # Level 1 (Root): type 3 (RT_ICON), type 14 (RT_GROUP_ICON)
    # Level 2 (Type 3): n_icons IDs (1..n_icons) -> Level 3 dirs
    # Level 2 (Type 14): ID 1 -> Level 3 dir
    # Level 3 (each leaf): 1 entry Lang 0x0409 -> IMAGE_RESOURCE_DATA_ENTRY (16 bytes)
    # Followed by aligned raw resource data payloads.

    root_size = 16 + 2 * 8
    l2_icon_off = root_size
    l2_icon_size = 16 + n_icons * 8
    l2_grp_off = l2_icon_off + l2_icon_size
    l2_grp_size = 16 + 8

    l3_offsets = []
    cursor = l2_grp_off + l2_grp_size
    for _ in range(n_icons + 1):
        l3_offsets.append(cursor)
        cursor += 16 + 8

    data_entries_off = []
    for _ in range(n_icons + 1):
        data_entries_off.append(cursor)
        cursor += 16

    payload_offset = align_up(cursor, 8)
    payloads = [f[6] for f in frames] + [bytes(grp_data)]
    payload_rvas = []
    payload_buf = bytearray()
    for p in payloads:
        while (payload_offset + len(payload_buf)) % 4 != 0:
            payload_buf.append(0)
        payload_rvas.append((rsrc_rva + payload_offset + len(payload_buf), len(p)))
        payload_buf.extend(p)

    tree = bytearray()
    # Root directory
    tree.extend(struct.pack("<IIHHHH", 0, 0, 0, 0, 0, 2))
    tree.extend(struct.pack("<II", 3, 0x80000000 | l2_icon_off))
    tree.extend(struct.pack("<II", 14, 0x80000000 | l2_grp_off))

    # Level 2: RT_ICON (1..n_icons)
    tree.extend(struct.pack("<IIHHHH", 0, 0, 0, 0, 0, n_icons))
    for idx in range(n_icons):
        tree.extend(struct.pack("<II", idx + 1, 0x80000000 | l3_offsets[idx]))

    # Level 2: RT_GROUP_ICON (ID 1)
    tree.extend(struct.pack("<IIHHHH", 0, 0, 0, 0, 0, 1))
    tree.extend(struct.pack("<II", 1, 0x80000000 | l3_offsets[n_icons]))

    # Level 3 directories (Lang 0x0409)
    for i in range(n_icons + 1):
        tree.extend(struct.pack("<IIHHHH", 0, 0, 0, 0, 0, 1))
        tree.extend(struct.pack("<II", 0x0409, data_entries_off[i]))

    # Data entries
    for rva, size in payload_rvas:
        tree.extend(struct.pack("<IIII", rva, size, 0, 0))

    while len(tree) < payload_offset:
        tree.append(0)
    tree.extend(payload_buf)
    return bytes(tree)


def build_idata_section(idata_rva: int):
    kernel32_funcs = [
        "ExpandEnvironmentStringsW",
        "GetFileAttributesW",
        "CreateProcessW",
        "CloseHandle",
        "ExitProcess",
    ]
    shell32_funcs = [
        "ShellExecuteW",
    ]

    # Layout:
    # 3 * IMAGE_IMPORT_DESCRIPTOR (60 bytes) -> padded to 64
    # ILT kernel32: (5 + 1) * 8 = 48 bytes
    # ILT shell32:  (1 + 1) * 8 = 16 bytes
    # IAT kernel32: (5 + 1) * 8 = 48 bytes
    # IAT shell32:  (1 + 1) * 8 = 16 bytes
    # Hint/Name entries + DLL ASCII names

    desc_size = 64
    ilt_k32_off = desc_size
    ilt_s32_off = ilt_k32_off + (len(kernel32_funcs) + 1) * 8
    iat_k32_off = ilt_s32_off + (len(shell32_funcs) + 1) * 8
    iat_s32_off = iat_k32_off + (len(kernel32_funcs) + 1) * 8
    str_off = iat_s32_off + (len(shell32_funcs) + 1) * 8

    str_buf = bytearray()

    def add_hint_name(name: str) -> int:
        if len(str_buf) % 2 != 0:
            str_buf.append(0)
        rva = idata_rva + str_off + len(str_buf)
        str_buf.extend(struct.pack("<H", 0))
        str_buf.extend(name.encode("ascii") + b"\x00")
        if len(str_buf) % 2 != 0:
            str_buf.append(0)
        return rva

    def add_dll_name(name: str) -> int:
        rva = idata_rva + str_off + len(str_buf)
        str_buf.extend(name.encode("ascii") + b"\x00")
        return rva

    k32_hint_rvas = [add_hint_name(fn) for fn in kernel32_funcs]
    s32_hint_rvas = [add_hint_name(fn) for fn in shell32_funcs]
    k32_name_rva = add_dll_name("KERNEL32.dll")
    s32_name_rva = add_dll_name("SHELL32.dll")

    iat_rvas = {}
    for i, fn in enumerate(kernel32_funcs):
        iat_rvas[fn] = idata_rva + iat_k32_off + i * 8
    for i, fn in enumerate(shell32_funcs):
        iat_rvas[fn] = idata_rva + iat_s32_off + i * 8

    sec = bytearray()
    # Descriptor 0: KERNEL32.dll
    sec.extend(
        struct.pack(
            "<IIIII",
            idata_rva + ilt_k32_off,
            0,
            0,
            k32_name_rva,
            idata_rva + iat_k32_off,
        )
    )
    # Descriptor 1: SHELL32.dll
    sec.extend(
        struct.pack(
            "<IIIII",
            idata_rva + ilt_s32_off,
            0,
            0,
            s32_name_rva,
            idata_rva + iat_s32_off,
        )
    )
    # Null terminator descriptor + 4 byte alignment pad
    sec.extend(b"\x00" * 24)

    # ILT kernel32 + shell32
    for rva in k32_hint_rvas:
        sec.extend(struct.pack("<Q", rva))
    sec.extend(struct.pack("<Q", 0))
    for rva in s32_hint_rvas:
        sec.extend(struct.pack("<Q", rva))
    sec.extend(struct.pack("<Q", 0))

    # IAT kernel32 + shell32 (identical initially to ILT)
    for rva in k32_hint_rvas:
        sec.extend(struct.pack("<Q", rva))
    sec.extend(struct.pack("<Q", 0))
    for rva in s32_hint_rvas:
        sec.extend(struct.pack("<Q", rva))
    sec.extend(struct.pack("<Q", 0))

    sec.extend(str_buf)

    iat_total_off = iat_k32_off
    iat_total_size = (len(kernel32_funcs) + 1 + len(shell32_funcs) + 1) * 8
    return bytes(sec), iat_rvas, idata_rva + iat_total_off, iat_total_size


def build_rdata_section(rdata_rva: int, safe_origin: str):
    candidates = [
        r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
        r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
        r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
        r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
        r"%LocalAppData%\Google\Chrome\Application\chrome.exe",
    ]
    buf = bytearray()
    candidates_rva = rdata_rva + len(buf)
    for c in candidates:
        buf.extend(encode_utf16(c))
    buf.extend(b"\x00\x00")  # empty string sentinel

    args_suffix_rva = rdata_rva + len(buf)
    buf.extend(encode_utf16(f'" --app="{safe_origin}" --new-window --window-position=0,0 --start-maximized'))

    open_rva = rdata_rva + len(buf)
    buf.extend(encode_utf16("open"))

    url_rva = rdata_rva + len(buf)
    buf.extend(encode_utf16(safe_origin))

    return bytes(buf), {
        "candidates": candidates_rva,
        "args_suffix": args_suffix_rva,
        "open": open_rva,
        "url": url_rva,
    }


def assemble_text_section(text_rva: int, rdata_rvas: dict, iat_rvas: dict) -> bytes:
    # Assemble raw machine code with placeholder RIP displacements, then patch exact disp32s
    asm_lines = """
.intel_syntax noprefix
.text
.global _start
_start:
    and rsp, -16
    sub rsp, 0xE00
    lea r12, [rip + 0x11111111]
try_next_browser:
    cmp word ptr [r12], 0
    je fallback_shell_execute
    mov rcx, r12
    lea rdx, [rsp + 0x100]
    mov r8d, 512
    call qword ptr [rip + 0x22222221]
    test eax, eax
    jz advance_browser
    cmp eax, 512
    ja advance_browser
    lea rcx, [rsp + 0x100]
    call qword ptr [rip + 0x22222222]
    cmp eax, -1
    je advance_browser
    test eax, 0x10
    jnz advance_browser

    lea rdi, [rsp + 0x500]
    mov word ptr [rdi], 0x0022
    add rdi, 2
    lea rsi, [rsp + 0x100]
    cld
copy_path:
    lodsw
    test ax, ax
    jz path_done
    stosw
    jmp copy_path
path_done:
    lea rsi, [rip + 0x11111112]
copy_args:
    lodsw
    stosw
    test ax, ax
    jnz copy_args

    lea rdi, [rsp + 0x60]
    xor eax, eax
    mov ecx, 20
    rep stosq
    mov dword ptr [rsp + 0x60], 104
    mov dword ptr [rsp + 0x9C], 1
    mov word ptr [rsp + 0xA0], 3

    lea rcx, [rsp + 0x100]
    lea rdx, [rsp + 0x500]
    xor r8d, r8d
    xor r9d, r9d
    mov qword ptr [rsp + 0x20], 0
    mov qword ptr [rsp + 0x28], 0
    mov qword ptr [rsp + 0x30], 0
    mov qword ptr [rsp + 0x38], 0
    lea rax, [rsp + 0x60]
    mov qword ptr [rsp + 0x40], rax
    lea rax, [rsp + 0xE0]
    mov qword ptr [rsp + 0x48], rax
    call qword ptr [rip + 0x22222223]
    test eax, eax
    jz advance_browser

    mov rcx, qword ptr [rsp + 0xE0]
    call qword ptr [rip + 0x22222224]
    mov rcx, qword ptr [rsp + 0xE8]
    call qword ptr [rip + 0x22222224]
    xor ecx, ecx
    call qword ptr [rip + 0x22222225]

advance_browser:
    cmp word ptr [r12], 0
    je advance_done
    add r12, 2
    jmp advance_browser
advance_done:
    add r12, 2
    jmp try_next_browser

fallback_shell_execute:
    xor ecx, ecx
    lea rdx, [rip + 0x11111113]
    lea r8, [rip + 0x11111114]
    xor r9d, r9d
    mov qword ptr [rsp + 0x20], 0
    mov qword ptr [rsp + 0x28], 3
    call qword ptr [rip + 0x22222226]
    xor ecx, ecx
    call qword ptr [rip + 0x22222225]
"""
    with tempfile.TemporaryDirectory() as d:
        s_path = os.path.join(d, "entry.s")
        o_path = os.path.join(d, "entry.o")
        b_path = os.path.join(d, "entry.bin")
        with open(s_path, "w") as f:
            f.write(asm_lines)
        subprocess.check_call(["as", "-64", s_path, "-o", o_path])
        subprocess.check_call(["objcopy", "-O", "binary", "-j", ".text", o_path, b_path])
        with open(b_path, "rb") as f:
            code = bytearray(f.read())

    replacements = [
        (b"\x11\x11\x11\x11", rdata_rvas["candidates"]),
        (b"\x12\x11\x11\x11", rdata_rvas["args_suffix"]),
        (b"\x13\x11\x11\x11", rdata_rvas["open"]),
        (b"\x14\x11\x11\x11", rdata_rvas["url"]),
        (b"\x21\x22\x22\x22", iat_rvas["ExpandEnvironmentStringsW"]),
        (b"\x22\x22\x22\x22", iat_rvas["GetFileAttributesW"]),
        (b"\x23\x22\x22\x22", iat_rvas["CreateProcessW"]),
        (b"\x24\x22\x22\x22", iat_rvas["CloseHandle"]),
        (b"\x25\x22\x22\x22", iat_rvas["ExitProcess"]),
        (b"\x26\x22\x22\x22", iat_rvas["ShellExecuteW"]),
    ]

    for marker, target_rva in replacements:
        start = 0
        found = 0
        while True:
            idx = code.find(marker, start)
            if idx == -1:
                break
            next_instr_rva = text_rva + idx + 4
            disp32 = target_rva - next_instr_rva
            code[idx : idx + 4] = struct.pack("<i", disp32)
            start = idx + 4
            found += 1
        if found == 0:
            raise RuntimeError(f"Placeholder {marker.hex()} not found in machine code")

    return bytes(code)


def compute_pe_checksum(pe_bytes: bytearray, checksum_offset: int) -> int:
    total = 0
    length = len(pe_bytes)
    for pos in range(0, length, 2):
        if pos == checksum_offset or pos == checksum_offset + 2:
            word = 0
        elif pos + 1 < length:
            word = pe_bytes[pos] | (pe_bytes[pos + 1] << 8)
        else:
            word = pe_bytes[pos]
        total += word
        total = (total & 0xFFFF) + (total >> 16)
    total = (total & 0xFFFF) + (total >> 16)
    return (total + length) & 0xFFFFFFFF


def build_pe_exe(ico_bytes: bytes, safe_origin: str) -> bytes:
    if not re.match(r"^https?://[a-zA-Z0-9.:-]+$", safe_origin):
        raise ValueError("Invalid origin URL")

    file_align = 0x200
    sec_align = 0x1000
    headers_size = 0x400

    text_rva = 0x1000
    rdata_rva = 0x2000

    rdata_raw, rdata_rvas = build_rdata_section(rdata_rva, safe_origin)
    idata_rva = align_up(rdata_rva + len(rdata_raw), sec_align)

    idata_raw, iat_rvas, iat_dir_rva, iat_dir_size = build_idata_section(idata_rva)
    rsrc_rva = align_up(idata_rva + len(idata_raw), sec_align)

    rsrc_raw = build_rsrc_section(rsrc_rva, ico_bytes)
    reloc_rva = align_up(rsrc_rva + len(rsrc_raw), sec_align)
    reloc_raw = struct.pack("<IIHH", text_rva, 12, 0, 0)

    text_raw = assemble_text_section(text_rva, rdata_rvas, iat_rvas)

    sections = [
        (b".text\x00\x00\x00", text_rva, text_raw, 0x60000020),
        (b".rdata\x00\x00", rdata_rva, rdata_raw, 0x40000040),
        (b".idata\x00\x00", idata_rva, idata_raw, 0xC0000040),
        (b".rsrc\x00\x00\x00", rsrc_rva, rsrc_raw, 0x40000040),
        (b".reloc\x00\x00", reloc_rva, reloc_raw, 0x42000040),
    ]

    sec_table = bytearray()
    sec_payloads = bytearray()
    raw_ptr = headers_size
    for name, rva, raw_data, chars in sections:
        padded = pad_to(raw_data, file_align)
        sec_table.extend(
            struct.pack(
                "<8sIIIIIIHHI",
                name,
                len(raw_data),
                rva,
                len(padded),
                raw_ptr,
                0,
                0,
                0,
                0,
                chars,
            )
        )
        sec_payloads.extend(padded)
        raw_ptr += len(padded)

    size_of_image = align_up(reloc_rva + len(reloc_raw), sec_align)

    # DOS Header (64 bytes) + 64-byte stub -> PE header at 0x80
    dos_hdr = bytearray(64)
    dos_hdr[0:2] = b"MZ"
    struct.pack_into("<H", dos_hdr, 2, 0x90)
    struct.pack_into("<H", dos_hdr, 4, 3)
    struct.pack_into("<H", dos_hdr, 8, 4)
    struct.pack_into("<H", dos_hdr, 12, 0xFFFF)
    struct.pack_into("<H", dos_hdr, 16, 0xB8)
    struct.pack_into("<H", dos_hdr, 24, 0x40)
    struct.pack_into("<I", dos_hdr, 0x3C, 0x80)
    dos_stub = b"\x0e\x1f\xba\x0e\x00\xb4\x09\xcd\x21\xb8\x01\x4c\xcd\x21This program cannot be run in DOS mode.\r\r\n$"
    dos_stub = dos_stub.ljust(64, b"\x00")

    pe_sig = b"PE\x00\x00"
    coff_hdr = struct.pack(
        "<HHIIIHH",
        0x8664,  # AMD64
        len(sections),
        0,
        0,
        0,
        0xF0,    # SizeOfOptionalHeader
        0x0022,  # EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE
    )

    opt_hdr = bytearray(0xF0)
    struct.pack_into(
        "<HBBIIIIIQIIHHHHHHIIIIHHQQQQII",
        opt_hdr,
        0,
        0x020B,             # Magic: PE32+
        14,                 # MajorLinkerVersion
        0,                  # MinorLinkerVersion
        align_up(len(text_raw), file_align),
        align_up(len(rdata_raw), file_align)
        + align_up(len(idata_raw), file_align)
        + align_up(len(rsrc_raw), file_align)
        + align_up(len(reloc_raw), file_align),
        0,                  # SizeOfUninitializedData
        text_rva,           # AddressOfEntryPoint
        text_rva,           # BaseOfCode
        0x0000000140000000, # ImageBase
        sec_align,          # SectionAlignment
        file_align,         # FileAlignment
        6, 0,               # OS version
        1, 0,               # Image version
        6, 0,               # Subsystem version
        0,                  # Win32VersionValue
        size_of_image,      # SizeOfImage
        headers_size,       # SizeOfHeaders
        0,                  # CheckSum (filled after assembly)
        2,                  # Subsystem: WINDOWS_GUI
        0x8160,             # HIGH_ENTROPY_VA | DYNAMIC_BASE | NX_COMPAT | TERMINAL_SERVER_AWARE
        0x100000, 0x1000,   # Stack reserve / commit
        0x100000, 0x1000,   # Heap reserve / commit
        0,                  # LoaderFlags
        16,                 # NumberOfRvaAndSizes
    )

    # DataDirectories (starts at offset 0x70 inside opt_hdr)
    dd_off = 0x70
    # [1] Import Directory
    struct.pack_into("<II", opt_hdr, dd_off + 1 * 8, idata_rva, len(idata_raw))
    # [2] Resource Directory
    struct.pack_into("<II", opt_hdr, dd_off + 2 * 8, rsrc_rva, len(rsrc_raw))
    # [5] Base Relocation Table
    struct.pack_into("<II", opt_hdr, dd_off + 5 * 8, reloc_rva, len(reloc_raw))
    # [12] IAT
    struct.pack_into("<II", opt_hdr, dd_off + 12 * 8, iat_dir_rva, iat_dir_size)

    pe = bytearray(dos_hdr + dos_stub + pe_sig + coff_hdr + opt_hdr + sec_table)
    if len(pe) > headers_size:
        raise RuntimeError("PE headers exceed SizeOfHeaders")
    pe.extend(b"\x00" * (headers_size - len(pe)))
    pe.extend(sec_payloads)

    checksum_file_offset = 0x80 + 4 + 20 + 64
    checksum = compute_pe_checksum(pe, checksum_file_offset)
    struct.pack_into("<I", pe, checksum_file_offset, checksum)
    return bytes(pe)


def main():
    if len(sys.argv) != 4:
        print("Usage: build_windows_exe.py <ico_path> <origin_url> <out_zip_path>", file=sys.stderr)
        sys.exit(1)

    ico_path, safe_origin, out_zip_path = sys.argv[1], sys.argv[2], sys.argv[3]
    with open(ico_path, "rb") as f:
        ico_bytes = f.read()

    exe_bytes = build_pe_exe(ico_bytes, safe_origin)

    with zipfile.ZipFile(out_zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        info = zipfile.ZipInfo("KhmerDub Studio Pro.exe")
        info.external_attr = 0o755 << 16
        zf.writestr(info, exe_bytes)


if __name__ == "__main__":
    main()
