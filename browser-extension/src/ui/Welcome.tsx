import { useEffect, useState, type ReactNode } from "react";
import { EyeOff, HardDrive, SlidersHorizontal } from "lucide-react";
import { api } from "./extensionAdapter";
import { NotebookScene } from "./Icon";
import "../ui-styles/welcome.css";

type Step = "loading" | "loadError" | "choice" | "saving" | "saveError" | "ready";

export default function Welcome({ popup, children }: { popup: boolean; children: ReactNode }) {
  const [step, setStep] = useState<Step>("loading");

  useEffect(() => {
    if (step !== "loading") return;
    let cancelled = false;
    async function load() {
      try {
        const { settings } = await api.getStatus();
        const confirmed = settings.onboarded;
        if (!cancelled) setStep(confirmed ? "ready" : "choice");
      } catch {
        if (!cancelled) setStep("loadError");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [step]);

  async function choose(paused: boolean) {
    setStep("saving");
    try {
      await api.setPaused(paused);
      setStep("ready");
    } catch {
      setStep("saveError");
    }
  }

  if (step === "ready") return children;

  const saving = step === "saving";
  return (
    <main className="web-welcome" data-popup={popup}>
      <div className="welcome-card">
        {step === "loading" || step === "loadError" ? (
          <div className="welcome-status">
            {step === "loading" ? <p role="status">正在读取设置…</p> : <>
              <p role="alert">无法读取计时设置，请重试。</p>
              <button type="button" onClick={() => setStep("loading")}>重试</button>
            </>}
          </div>
        ) : (
          <>
            <NotebookScene asleep={false} />
            <div className="welcome-content">
              <h1>允许 Snoop 统计网站用时吗？</h1>
              <ul>
                <li><HardDrive aria-hidden />默认仅在浏览器中保存网站域名和停留时间。</li>
                <li><EyeOff aria-hidden />排除无痕窗口，不保存网址路径或网页标题。</li>
                <li><SlidersHorizontal aria-hidden />可随时暂停计时，也可在设置中忽略指定网站。</li>
              </ul>
              <section className="welcome-permissions">
                <h2>浏览器权限用途</h2>
                <dl>
                  <dt>tabs</dt><dd>读取当前标签页的网址，提取域名</dd>
                  <dt>favicon</dt><dd>从浏览器本地读取网站图标</dd>
                  <dt>idle</dt><dd>检测屏幕锁定，锁屏时停止计时</dd>
                  <dt>alarms</dt><dd>定期检查计时状态，清理过期记录</dd>
                </dl>
              </section>
              <p>只有在设置中选择连接 Snoop 桌面端时，才会请求本机通信权限。</p>
              {step === "saveError" && <p role="alert">未能保存选择，请再次点击下方按钮重试。</p>}
              <div className="welcome-actions" aria-busy={saving}>
                <button type="button" className="welcome-start" disabled={saving} onClick={() => choose(false)}>
                  开启网站计时
                </button>
                <button type="button" disabled={saving} onClick={() => choose(true)}>暂不开启</button>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
