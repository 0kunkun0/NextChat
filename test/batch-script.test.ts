import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Windows 批处理的坑：
 *   - 必须 CRLF 换行，LF 会让 cmd.exe 把一行拆成好几条命令（报
 *     `'n' 不是内部或外部命令`、`'"PY="' 不是内部或外部命令`）；
 *   - 内容必须是纯 ASCII：cmd 按当前代码页读文件，UTF-8 中文会被读成
 *     乱码再当成命令执行（`'嶅埌' 不是内部或外部命令`）。
 *
 * 这两点都不会在开发机上暴露（VS Code 显示正常），所以用测试钉住。
 */
describe("tools/nextchat-console/nextchat-console.bat", () => {
  const file = join(
    process.cwd(),
    "tools",
    "nextchat-console",
    "nextchat-console.bat",
  );
  const content = readFileSync(file, "utf8");

  test("使用 CRLF 换行", () => {
    const crlf = (content.match(/\r\n/g) ?? []).length;
    const bareLf = (content.match(/(?<!\r)\n/g) ?? []).length;
    expect(crlf).toBeGreaterThan(0);
    expect(bareLf).toBe(0);
  });

  test("只有 ASCII 字符（避免代码页乱码）", () => {
    expect(content).toMatch(/^[\x00-\x7F]*$/);
  });

  test("先检查 python / py，再运行同目录的 console.py", () => {
    expect(content).toContain("where python");
    expect(content).toContain("where py");
    expect(content).toContain('"%~dp0console.py"');
  });
});
