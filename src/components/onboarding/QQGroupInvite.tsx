import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight } from "lucide-react";
import { tr } from "../../i18n";
import Modal, { ModalClose } from "../shared/Modal";
import { SnoopCatFace } from "../shared/SnoopCatFace";

export const QQ_GROUP_URL = "https://qm.qq.com/q/PmKmgf3aQC";

function InviteArt() {
  return (
    <svg className="qq-invite-art" viewBox="0 0 184 108" aria-hidden>
      <ellipse cx="86" cy="100" rx="47" ry="5" fill="var(--color-accent)" opacity=".13" />
      <g transform="translate(26 46) rotate(-10)">
        <path fill="#bbb0ff" d="M-19 0a17 15 0 1 1 31 9l1 9-10-4C-9 17-19 10-19 0Z" />
        <path fill="#fff" d="M-2 8-10 0C-14-6-6-10-2-5C2-10 10-6 6 0Z" />
      </g>
      <g transform="translate(85 62) rotate(-6) scale(.48)">
        <SnoopCatFace gaze="right" outline="#483970" outlineWidth={5} />
      </g>
      <g transform="translate(147 26) rotate(8)">
        <path fill="#7161dc" d="M-26 0Q-26-19 0-19T26 0Q26 19 0 19L-14 28-12 17Q-26 14-26 0Z" />
        {[-11, 0, 11].map(x => <circle key={x} cx={x} r="3.4" fill="white" />)}
      </g>
      <path fill="#ffac55" d="M27 14Q34 14 34 6Q34 14 41 14Q34 14 34 22Q34 14 27 14M139 74Q149 74 149 63Q149 74 159 74Q149 74 149 85Q149 74 139 74" />
    </svg>
  );
}

export default function QQGroupInvite({ onDismiss }: { onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function join(close: () => void) {
    setBusy(true);
    setFailed(false);
    try {
      await openUrl(QQ_GROUP_URL);
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <Modal className="qq-invite modal-illustrated" titleId="qq-invite-title" descriptionId="qq-invite-desc"
      busy={busy} onDismiss={onDismiss}>
      {close => <>
        <ModalClose onClick={close} disabled={busy} />
        <div className="modal-scroll scroll-area">
          <InviteArt />
          <h2 id="qq-invite-title">{tr("欢迎加入 Snoop QQ 群")}</h2>
          <p id="qq-invite-desc">
            {tr("交流使用心得，反馈问题，或是分享新点子。")}<br />
            {tr("以后也可以在「设置 → 关于」找到加群链接。")}
          </p>
          {failed && <p role="alert" className="modal-error">{tr("无法打开链接，请检查默认浏览器")}</p>}
        </div>
        <footer className="modal-actions">
          <button type="button" className="modal-btn" data-initial-focus onClick={close} disabled={busy}>
            {tr("暂不加入")}
          </button>
          <button type="button" className="modal-btn" data-action="primary" onClick={() => join(close)}
            disabled={busy} aria-busy={busy}>
            {busy ? tr("正在打开…") : tr("加入 QQ 群")}<ArrowUpRight size={16} aria-hidden />
          </button>
        </footer>
      </>}
    </Modal>
  );
}
