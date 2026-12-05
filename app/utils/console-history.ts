/**
 * 管理控制台的历史记录处理（纯函数，便于单测）。
 *
 * 需求：`login admin <密码>` 这种带密码的命令
 *   - 不能进历史（否则按 ↑ 就把密码翻出来）；
 *   - 回显时要打码。
 */

/** 是否包含密码（login / set password / set user password） */
export function isSensitiveCommand(line: string): boolean {
  const value = line.trim();
  return (
    /^login\s+.+/i.test(value) ||
    /^set\s+password\s+.*/i.test(value) ||
    /^set\s+user\s+password\s+.+/i.test(value)
  );
}

/** 回显时把密码换成 ****** */
export function redactCommand(line: string): string {
  const value = line.trim();
  if (!isSensitiveCommand(value)) return value;

  const parts = value.split(/\s+/);

  // login <user> <pwd>
  if (/^login\s+/i.test(value)) {
    return [parts[0], parts[1], parts.length > 2 ? "******" : ""]
      .filter(Boolean)
      .join(" ");
  }

  // set password <pwd>
  if (/^set\s+password\s+/i.test(value)) {
    return "set password ******";
  }

  // set user password <user> <pwd>
  return [
    parts[0],
    parts[1],
    parts[2],
    parts[3],
    parts.length > 4 ? "******" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** `history clear` / `history -c` / `clear history` */
export function isClearHistoryCommand(line: string): boolean {
  return /^(history\s+(clear|-c)|clear\s+history)$/i.test(line.trim());
}
