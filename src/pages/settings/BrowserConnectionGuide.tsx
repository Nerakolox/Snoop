import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, ExternalLink, Puzzle } from "lucide-react";
import SettingsDialog from "../../components/SettingsDialog";
import { SnoopCatFace } from "../../components/shared/SnoopCatFace";
import { tr } from "../../i18n";

const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/kokhogibcaoohhblncojjaadhjgenohm";
const EDGE_STORE_URL = "https://microsoftedge.microsoft.com/addons/detail/dajkcmfmjhlnjpnipidnabfhdhppkbab";
const RELEASES_URL = "https://github.com/Nerakolox/Snoop/releases";

function BrowserIllustration() {
  return (
    <svg className="pref-browser-art" viewBox="0 0 232 166" aria-hidden="true">
      <ellipse cx="118" cy="145" rx="91" ry="7" fill="var(--pref-wash)" />
      <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" stroke="#514378">
        <g transform="translate(140 41) rotate(7) scale(.39)">
          <SnoopCatFace gaze="left" outline="#514378" outlineWidth={6} />
          <path d="M-111 5l20 6m-22 15 21-3M94 9l19-9m-17 22 20 2" strokeWidth="5" />
        </g>
        <rect x="41" y="54" width="150" height="89" rx="11" fill="#cec4ff" />
        <path d="M41 75h150v57q0 11-11 11H52q-11 0-11-11Z" fill="#faf9ff" />
        <path d="M55 65h.1m9 0h.1m9 0h.1" strokeWidth="4.5" />
        <path d="M113 59a8 8 0 0 1 16 0v3a8 8 0 0 1-16 0Zm39 0a8 8 0 0 1 16 0v3a8 8 0 0 1-16 0Z" fill="#fbeed7" />
        <g strokeWidth="7">
          <path d="M76 93h86m-86 16h86m-86 16h86" stroke="#e9e5fa" />
          <path d="M76 93h69m-69 16h48m-48 16h28" stroke="#9382ed" />
          <path d="M61 93h.1m-.1 16h.1m-.1 16h.1" stroke="#f7b466" />
        </g>
        <g transform="translate(175 102) rotate(12)">
          <circle cx="20" cy="20" r="22" fill="#7663de" />
          <g fill="none" stroke="#fff" strokeWidth="1.8">
            <circle cx="20" cy="20" r="13" />
            <ellipse cx="20" cy="20" rx="6" ry="13" />
            <path d="M8 16h24M8 24h24" />
          </g>
        </g>
        <path d="M65 19q0 12 11 12-11 0-11 12 0-12-11-12 11 0 11-12Z" fill="#ffce7f" strokeWidth="1.8" />
        <path d="M27 83v10m-5-5h10m169-37v10m-5-5h10" stroke="#a496e9" />
      </g>
    </svg>
  );
}

function InstallationGuide({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>();
  const hostCommand = document.body.dataset.platform === "macos"
    ? "bash scripts/browser-native-host-dev-macos.sh install"
    : ".\\scripts\\browser-native-host-dev.ps1 -Action Install";

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      setCopied(null);
    }
  }

  function line(text: string) {
    const label = tr("复制 {0}", text);
    return (
      <div>
        <code>{text}</code>
        <button type="button" className="pref-icon" title={label} aria-label={label} onClick={() => void copy(text)}>
          {copied === text ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        </button>
      </div>
    );
  }

  return (
    <SettingsDialog title={import.meta.env.DEV ? tr("插件安装指南") : tr("离线安装")}
      icon={Puzzle} confirm={tr("知道了")} onConfirm={onClose}>
      {import.meta.env.DEV ? (
        <>
          <p>{tr("启动 Snoop 开发版后，在项目根目录依次运行以下命令，构建插件并注册本机通信程序。")}</p>
          <div className="pref-browser-commands">
            {line("npm --prefix browser-extension run build:dev")}
            {line(hostCommand)}
          </div>
        </>
      ) : (
        <>
          <p>{tr("从 GitHub Releases 下载 {0} 并解压。", "snoop-browser-extension-offline-*.zip")}</p>
          <button type="button" className="pref-link" onClick={() => void openUrl(RELEASES_URL).catch(() => {})}>
            {tr("打开 GitHub Releases")}<ExternalLink size={13} aria-hidden />
          </button>
        </>
      )}
      <p>{tr("在浏览器地址栏输入 Chrome 或 Edge 对应的地址，打开「开发者模式」。")}</p>
      <div className="pref-browser-commands">
        {line("chrome://extensions/")}
        {line("edge://extensions/")}
      </div>
      {import.meta.env.DEV ? (
        <p>{tr("点击「加载已解压的扩展程序」，选择 {0} 文件夹。打开插件，点击「开启网站计时」。", "browser-extension/dist-dev")}</p>
      ) : (
        <>
          <p>{tr("点击「加载已解压的扩展程序」，选择解压后包含 manifest.json 的文件夹。")}</p>
          <p>{tr("离线版需要手动更新。将新版本解压覆盖到原目录，再在扩展页重新加载，即可保留本地记录和配对。")}</p>
        </>
      )}
      {copied === null && <p role="alert">{tr("复制失败，请选中文字手动复制。")}</p>}
    </SettingsDialog>
  );
}

export default function BrowserConnectionGuide() {
  const [showInstall, setShowInstall] = useState(false);
  return (
    <div className="pref-browser-guide">
      <div>
        <p>{tr("连接浏览器插件后，左侧会显示「网站」，可查看各网站的停留时长和排行。")}</p>
        <ol className="pref-browser-steps">
          <li>
            <span>{tr("在 Chrome 或 Edge 中安装 Snoop 插件。")}</span>
            {import.meta.env.DEV ? (
              <button type="button" className="pref-link" onClick={() => setShowInstall(true)}>
                <Puzzle size={15} aria-hidden />{tr("插件安装指南")}
              </button>
            ) : (
              <span className="pref-browser-stores">
                <button type="button" className="pref-link" onClick={() => void openUrl(CHROME_STORE_URL).catch(() => {})}>
                  {tr("Chrome 应用商店")}<ExternalLink size={13} aria-hidden />
                </button>
                <button type="button" className="pref-link" onClick={() => void openUrl(EDGE_STORE_URL).catch(() => {})}>
                  {tr("Edge 扩展商店")}<ExternalLink size={13} aria-hidden />
                </button>
                <button type="button" className="pref-link" onClick={() => setShowInstall(true)}>
                  <Puzzle size={15} aria-hidden />{tr("离线安装")}
                </button>
              </span>
            )}
          </li>
          <li>{tr("在插件设置中点击「连接 Snoop」，回到这里核对 6 位配对码并允许连接。")}</li>
          <li>{tr("返回插件，选择同步范围并点击「确认同步」。")}</li>
        </ol>
      </div>
      <BrowserIllustration />
      {showInstall && <InstallationGuide onClose={() => setShowInstall(false)} />}
    </div>
  );
}
