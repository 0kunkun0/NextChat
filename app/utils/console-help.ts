/**
 * 管理控制台的帮助文案（服务端和网页共用，避免两边写得不一样）。
 */

export type HelpItem = {
  /** 命令示例 */
  usage: string;
  /** 说明 */
  description: string;
  /** 是否仅管理员可用 */
  admin?: boolean;
};

export const CONSOLE_HELP: HelpItem[] = [
  { usage: "init", description: "初始化用户系统（创建 admin / Admin@123）" },
  { usage: "login <user> <pwd>", description: "登录并获取会话令牌" },
  { usage: "logout", description: "退出登录" },
  { usage: "get limit", description: "查看自己的每日 token 额度" },
  {
    usage: "get level",
    description: "查看自己的账号级别（1 最高 / 3 最低）",
  },
  { usage: "get status", description: "查看自己的登录时间与 IP（最近 10 条）" },
  {
    usage: "get realtime [条数]",
    description: "查看最近的实时聊天消息（默认 10，最多 50）",
  },
  {
    usage: "send realtime <内容>",
    description: "以当前账号发一条实时聊天消息",
  },
  { usage: "set password <pwd>", description: "修改自己的密码" },
  { usage: "save", description: "确认保存（修改会实时写库）" },
  {
    usage: "add user <user> <pwd> [limit]",
    description: "添加用户（limit 默认 1000，-1 表示无限）",
    admin: true,
  },
  { usage: "list user", description: "列出所有用户及今日用量", admin: true },
  {
    usage: "list user status",
    description: "列出所有用户的登录时间与 IP（最近 10 条）",
    admin: true,
  },
  { usage: "get user <user>", description: "查看单个用户", admin: true },
  {
    usage: "set user level <user> <1|2|3>",
    description:
      "设置账号级别（1 可自定义备份名，2 默认备份名=账号名，3 只能用自己的 Upstash）",
    admin: true,
  },
  {
    usage: "set user limit <user> <limit>",
    description: "修改用户额度（-1 ~ 1e8）",
    admin: true,
  },
  {
    usage: "set user password <user> <pwd>",
    description: "修改用户密码",
    admin: true,
  },
  {
    usage: "set user enable|disable <user>",
    description: "启用 / 禁用账号",
    admin: true,
  },
  { usage: "del user <user>", description: "删除用户", admin: true },
  { usage: "download all", description: "导出用户库 JSON", admin: true },
  {
    usage: "upload all <json>",
    description: "导入用户库 JSON（命令行工具支持传文件路径）",
    admin: true,
  },
  {
    usage: "history clear",
    description: "清空命令历史（带密码的命令不会进历史）",
  },
  { usage: "clear / cls", description: "清屏" },
  { usage: "help / ?", description: "显示帮助" },
];

export function helpLines(): string[] {
  return [
    "可用命令（* 表示管理员）：",
    ...CONSOLE_HELP.map(
      (item) =>
        `  ${item.admin ? "* " : "  "}${item.usage.padEnd(38)}${
          item.description
        }`,
    ),
  ];
}
