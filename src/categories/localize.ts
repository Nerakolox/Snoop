import { isEnglish, tr, type Message } from "../i18n";
import type { CategoryRow } from "./types";

// 与后端的初始分类逐字段比对。用户改过名字或说明后，保留该字段的原文。
const defaults: Record<string, [Message, Message]> = {
  development: ["开发", "IDE、终端、版本控制、数据库"],
  communication: ["沟通", "微信、QQ、邮件、Slack、会议"],
  browsing: ["浏览", "浏览器"],
  entertainment: ["娱乐", "游戏、视频播放器、音乐"],
  design: ["设计", "Figma、Photoshop、剪辑、录屏"],
  document: ["文档", "Office、笔记、PDF"],
  system: ["系统", "资源管理器、任务管理器、系统工具、代理"],
  remote: ["远程控制", "ToDesk、向日葵、RDP、TeamViewer"],
  download: ["下载工具", "IDM、迅雷、BT"],
  ai_assistant: ["AI 助手", "ChatGPT、Claude、Gemini、Copilot 等独立桌面客户端；编辑器/IDE 里的 Copilot 插件不算，那是宿主开发工具"],
  other: ["其他", "无法归入以上任何一类"],
  uncategorized: ["未分类", "尚未归类的应用。此分类不参与 AI 分配，不会出现在分类 prompt 里。"],
};

export function categoryName({ id, name }: { id: string; name: string }): string {
  const preset = defaults[id];
  return preset && name === preset[0] ? tr(preset[0]) : name;
}

export function displayCategory(row: CategoryRow): CategoryRow {
  const preset = defaults[row.id];
  if (!preset || !isEnglish()) return row;
  return {
    ...row,
    name: categoryName(row),
    description: row.description === preset[1] ? tr(preset[1]) : row.description,
  };
}
