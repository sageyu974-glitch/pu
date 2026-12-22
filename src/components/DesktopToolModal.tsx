import React, { useEffect } from 'react';
import {
  Apple,
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  Maximize2,
  MonitorDown,
  Sparkles,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  applyToolFitScreen,
  isToolFitScreenEnabled,
  setToolFitScreenEnabled,
} from '../utils/toolWindowFit';

interface DesktopToolModalProps {
  open: boolean;
  onClose: () => void;
}

function triggerTextDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DesktopToolModal: React.FC<DesktopToolModalProps> = ({ open, onClose }) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } = usePWAInstall();
  const [fitScreenEnabled, setFitScreenEnabled] = React.useState<boolean>(() =>
    isToolFitScreenEnabled()
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const topLevelInstallUrl = appUrl ? `${appUrl}/?installApp=1` : '/?installApp=1';
  const windowsPackageUrl = `/api/desktop-package?origin=${encodeURIComponent(appUrl)}`;

  const handleDownloadMacLauncher = () => {
    const shScript = [
      '#!/bin/bash',
      `APP_URL="${appUrl}"`,
      'if [ -d "/Applications/Google Chrome.app" ]; then',
      '  open -na "Google Chrome" --args --app="$APP_URL" --new-window --start-maximized',
      'elif [ -d "/Applications/Microsoft Edge.app" ]; then',
      '  open -na "Microsoft Edge" --args --app="$APP_URL" --new-window --start-maximized',
      'else',
      '  open "$APP_URL"',
      'fi',
    ].join('\n');
    triggerTextDownload('KhmerDub-Studio-Pro.command', shScript, 'text/x-shellscript');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-[#181a22] border border-[#2d3242] rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-400/35 flex items-center justify-center">
              <Laptop className="w-4 h-4 text-cyan-300" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white font-km">ដំឡើងកម្មវិធីដាក់លើ Desktop</h3>
              <p className="text-[10.5px] text-zinc-400 font-km">
                បង្កើតរូប App ពិតប្រាកដលើកុំព្យូទ័រ មិនមែនរូបកងចក្រឡើយ
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close desktop tool modal"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-[#222530] hover:bg-rose-500/20 text-zinc-300 hover:text-rose-400 border border-[#323747] flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Desktop App Icon Live Preview */}
        <div className="rounded-xl bg-[#10131b] border border-[#282e3f] p-3.5 flex items-center gap-3.5">
          <div className="flex flex-col items-center shrink-0 w-20">
            <img
              src="/pwa-192x192.png"
              alt="KhmerDub Studio Pro Desktop App Icon"
              className="w-14 h-14 rounded-2xl shadow-[0_8px_24px_rgba(34,211,238,0.28)]"
            />
            <span className="mt-1.5 text-[10px] font-medium text-zinc-200 text-center leading-tight">
              KhmerDub Studio Pro
            </span>
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-300 font-km">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>រូបរាងកម្មវិធីលើ Desktop របស់អ្នក</span>
            </div>
            <p className="text-[10.5px] text-zinc-400 font-km leading-relaxed">
              ពេលដំឡើងរួច រូប Icon កម្មវិធីនេះនឹងបង្ហាញលើ Desktop កុំព្យូទ័រ ហើយចុចបើកចូលប្រើភ្លាមៗជាផ្ទាំងកម្មវិធីពេញលេញ។
            </p>
          </div>
        </div>

        {isInstalled && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-xs text-emerald-300 font-km">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>កម្មវិធីត្រូវបានដំឡើងជា Desktop App រួចរាល់ហើយ!</span>
          </div>
        )}

        {/* Tool Window Screen-Size Persistence Setting */}
        <div className="p-3 rounded-xl bg-[#111723] border border-[#253147] flex items-center justify-between gap-2.5">
          <div className="space-y-0.5 min-w-0">
            <div className="text-[11.5px] font-semibold text-zinc-100 font-km flex items-center gap-1.5">
              <Maximize2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>រក្សាទំហំ Tool ស្មើនឹងអេក្រង់</span>
            </div>
            <p className="text-[10px] text-zinc-400 font-km leading-snug">
              ពេលចេញ ឬបើកចូល Tool ម្ដងទៀត នឹងរក្សាទំហំពេញអេក្រង់កុំព្យូទ័រដូចដើមជានិច្ច
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const next = !fitScreenEnabled;
                setFitScreenEnabled(next);
                setToolFitScreenEnabled(next);
              }}
              className={`px-2.5 py-1 rounded-md text-[10.5px] font-semibold cursor-pointer transition-colors ${
                fitScreenEnabled
                  ? 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
                  : 'bg-[#1c2434] text-zinc-400 hover:text-zinc-200 border border-[#2d384f]'
              }`}
            >
              {fitScreenEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => {
                setFitScreenEnabled(true);
                setToolFitScreenEnabled(true);
                const resized = applyToolFitScreen(true);
                if (!resized && typeof document !== 'undefined' && document.documentElement.requestFullscreen && !document.fullscreenElement) {
                  void document.documentElement.requestFullscreen().catch(() => {});
                }
              }}
              title="ពង្រីកទំហំ Tool ស្មើនឹងអេក្រង់ឥឡូវនេះ"
              className="px-2 py-1 rounded-md bg-[#182336] hover:bg-[#22324d] border border-cyan-500/40 text-cyan-200 text-[10.5px] font-km font-semibold cursor-pointer"
            >
              ពេញអេក្រង់
            </button>
          </div>
        </div>

        <div className="space-y-2.5">
          {/* Option 1: Direct Browser 1-Click Native Desktop App Install */}
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={() => void install()}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 text-xs font-bold flex items-center justify-between cursor-pointer shadow-[0_0_20px_rgba(34,211,238,0.25)]"
            >
              <span className="flex items-center gap-2 font-km">
                <MonitorDown className="w-4 h-4" />
                ដំឡើង App ដាក់លើ Desktop ភ្លាមៗ
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-wide">1-Click</span>
            </button>
          )}

          {/* Option 1B: When in iframe, open top-level window so Chromium native Install App works directly */}
          {!isInstalled && !isInstallable && isInIframe && (
            <a
              href={topLevelInstallUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 text-xs font-bold flex items-center justify-between cursor-pointer shadow-[0_0_20px_rgba(34,211,238,0.25)]"
            >
              <span className="flex items-center gap-2 font-km">
                <MonitorDown className="w-4 h-4" />
                បើកផ្ទាំងពេញ ដើម្បី Install ជា App លើ Desktop
              </span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          )}

          {/* Option 2: Standalone Windows Desktop App executable (.exe inside .zip with embedded icon) */}
          <a
            href={windowsPackageUrl}
            download="KhmerDub-Studio-Pro-App.zip"
            className="w-full py-3 px-4 rounded-xl bg-[#252834] hover:bg-[#2d3140] border border-[#383d4e] text-left flex items-center justify-between cursor-pointer transition-colors"
          >
            <div className="space-y-0.5 pr-2">
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2 font-km">
                <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                ទាញយកកម្មវិធី Windows App (.exe)
              </div>
              <p className="text-[10px] text-zinc-400 font-km leading-relaxed">
                ពន្លា (.zip) អ្នកនឹងឃើញកម្មវិធី <strong>KhmerDub Studio Pro.exe</strong> ដែលមានរូប Logo ជាប់ស្រាប់ — ទាញដាក់លើ Desktop ហើយចុចបើកប្រើផ្ទាល់។
              </p>
              <p className="text-[9.5px] text-zinc-500 font-km">
                (បើ Windows បង្ហាញផ្ទាំងការពារលើកដំបូង សូមចុច More info រួចចុច Run anyway)
              </p>
            </div>
            <span className="text-[10px] font-mono-tabular text-cyan-300 shrink-0">.exe</span>
          </a>

          {/* Option 3: macOS launcher */}
          <button
            type="button"
            onClick={handleDownloadMacLauncher}
            className="w-full py-2.5 px-4 rounded-xl bg-[#21242f] hover:bg-[#2a2e3c] border border-[#323646] text-left flex items-center justify-between cursor-pointer transition-colors"
          >
            <span className="text-xs font-medium text-zinc-200 flex items-center gap-2 font-km">
              <Apple className="w-3.5 h-3.5 text-zinc-300" />
              ទាញយកសម្រាប់ macOS (.command)
            </span>
            <span className="text-[10px] font-mono-tabular text-zinc-400">.command</span>
          </button>
        </div>

        {!isInstalled && !isInIframe && !isInstallable && !isIOS && (
          <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/25 text-[11px] text-cyan-200 font-km leading-relaxed">
            ជម្រើសងាយបំផុត៖ ចុចរូប <strong>Install App</strong> នៅខាងស្ដាំរបារអាសយដ្ឋាន Browser (ឬ Menu &rarr; Cast, save, and share &rarr; Install KhmerDub Studio Pro) ឬទាញយកកញ្ចប់ <strong>.zip</strong> ខាងលើ។
          </div>
        )}

        {isIOS && !isInstalled && (
          <p className="text-[11px] text-zinc-400 font-km leading-relaxed">
            នៅលើ iPhone / iPad៖ ចុចប៊ូតុង <strong>Share</strong> រួចជ្រើស <strong>Add to Home Screen</strong> ដើម្បីប្រើជា App។
          </p>
        )}
      </div>
    </div>
  );
};
