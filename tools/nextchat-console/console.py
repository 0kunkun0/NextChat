#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NextChat 管理控制台（命令行工具）

设计：桌面端只负责「读一行 → POST 到服务端 → 打印返回」，
命令的解析与执行全在服务端 `/api/console/exec`，和网页版控制台完全一致。

用法：
    python console.py --url https://your-app.up.railway.app
    python console.py                 # 会提示输入地址（之后会记住）

环境变量：
    NEXTCHAT_URL    服务端地址（优先级低于 --url）
    NEXTCHAT_CONFIG 配置文件路径（默认 %APPDATA%/nextchat-console.json）

输入 help 或 ? 查看命令；输入 exit 退出。
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
import urllib.parse
from pathlib import Path

try:  # Windows 上尽量用 UTF-8 输出，避免中文乱码
    # 用 getattr 防止 Pylance 乱报错
    getattr(sys.stdout, "reconfigure", lambda **kwargs: None)(encoding="utf-8")
    getattr(sys.stderr, "reconfigure", lambda **kwargs: None)(encoding="utf-8")
except Exception:  # pragma: no cover
    pass


EXEC_PATH = "/api/console/exec"
TIMEOUT = 30

COLOR = {
    "reset": "\033[0m",
    "green": "\033[32m",
    "red": "\033[31m",
    "gray": "\033[90m",
    "cyan": "\033[36m",
}

HELP = """可用命令（* 需要管理员）：
  init                              初始化用户系统（admin / Admin@123）
  login <user> <pwd>                登录
  logout                            退出登录
  get limit                         查看自己的每日额度
  get level                         查看自己的账号级别（1 最高 / 3 最低）
  get timezone                      查看当前时区（每日额度重置用）
  get status                        查看自己的登录时间与 IP（最近 10 条）
  get realtime [条数]               查看最近的实时聊天消息（默认 10，最多 50）
  send realtime <内容>             以当前账号发一条实时聊天消息
  set password <pwd>                修改自己的密码
  save                              确认保存（修改会实时写库）
  * add user <user> <pwd> [limit]   添加用户（limit 默认 1000，-1 无限）
  * list user                       列出用户
  * list user status                列出所有用户的登录时间与 IP
  * get user <user>                 查看单个用户
  * set realtime save <分钟>        清理实时聊天 X 分钟前的消息/附件（1~999999）
  * set user level <user> <1|2|3>   设置账号级别
  * set user limit <user> <limit>   修改额度
  * set user password <user> <pwd>  修改密码
  * set user enable|disable <user>  启用 / 禁用
  * del user <user>                 删除用户
  * download all                    导出用户库 JSON 到当前目录
  * upload all <文件路径>           从文件导入用户库 JSON
发布 APK 更新：
  publish update <app> <apk路径> [--version 1.2.3] [--notes "说明"] [--force] [--min-version 1.0.0]

其它：help / ? / history clear / clear / cls / exit"""


def colorize(text, color):
    if not sys.stdout.isatty():
        return text
    return COLOR.get(color, "") + text + COLOR["reset"]


def enable_ansi():
    """Windows 10 以前的控制台需要开启 VT 处理。"""
    if os.name != "nt":
        return
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetStdHandle(-11)
        mode = ctypes.c_uint32()
        if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            kernel32.SetConsoleMode(handle, mode.value | 0x0004)
    except Exception:
        pass


def config_path() -> Path:
    override = os.environ.get("NEXTCHAT_CONFIG")
    if override:
        return Path(override)
    base = os.environ.get("APPDATA")
    if base:
        return Path(base) / "nextchat-console.json"
    return Path.home() / ".nextchat-console.json"


def load_config() -> dict:
    try:
        return json.loads(config_path().read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(data: dict):
    try:
        path = config_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def normalize_url(url: str) -> str:
    url = (url or "").strip()
    if not url:
        return ""
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    return url.rstrip("/")


def ask_url() -> str:
    saved = normalize_url(load_config().get("url", ""))
    hint = f" [{saved}]" if saved else ""
    while True:
        raw = input(f"服务端地址（例如 https://xxx.up.railway.app）{hint}: ").strip()
        if not raw and saved:
            return saved
        url = normalize_url(raw)
        if url:
            config = load_config()
            config["url"] = url
            save_config(config)
            return url


def post(url: str, body: dict, token: str):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = urllib.request.Request(
        url + EXEC_PATH, data=data, headers=headers, method="POST"
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        raw = response.read().decode("utf-8", errors="replace")
    return json.loads(raw or "{}")


def save_download(download: dict):
    filename = download.get("filename") or "nextchat-users.json"
    content = download.get("content") or ""
    target = Path.cwd() / filename
    target.write_text(content, encoding="utf-8")
    print(colorize(f"已保存到 {target}", "cyan"))


def read_upload_argument(args: str) -> str:
    """`upload all <path>`：如果参数是个存在的文件，就把内容内联进去。"""
    candidate = args.strip().strip('"').strip("'")
    if candidate and Path(candidate).is_file():
        return Path(candidate).read_text(encoding="utf-8")
    return args


def sha256_file(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def publish_update(url: str, args: str):
    """
    publish update <app> <apk 路径> [--version X] [--notes "..."] [--force] [--min-version X]

    直接 POST 二进制到 /api/updates/<app>，用 x-remote-token 鉴权
    （Upstash 的地址/令牌只在服务端，客户端拿不到）。
    """
    import re
    import shlex
    import time

    tokens = shlex.split(args)
    if len(tokens) < 2:
        print(
            colorize(
                '用法：publish update <app> <apk路径> [--version 1.2.3] [--notes "说明"] '
                "[--force] [--min-version 1.0.0]",
                "red",
            )
        )
        return

    app = re.sub(r"[^a-z0-9_-]", "", tokens[0].lower())
    file_path = Path(tokens[1])
    if not app:
        print(colorize("应用标识只能包含字母/数字/_/-", "red"))
        return
    if not file_path.is_file():
        print(colorize(f"找不到文件：{file_path}", "red"))
        return

    version = ""
    notes = ""
    force = False
    min_version = ""

    index = 2
    while index < len(tokens):
        item = tokens[index]
        if item == "--version" and index + 1 < len(tokens):
            version = tokens[index + 1]
            index += 2
            continue
        if item == "--notes" and index + 1 < len(tokens):
            notes = tokens[index + 1]
            index += 2
            continue
        if item == "--min-version" and index + 1 < len(tokens):
            min_version = tokens[index + 1]
            index += 2
            continue
        if item == "--force":
            force = True
            index += 1
            continue
        index += 1

    if not version:
        # 没给版本号就用时间戳，保证每次上传都是新版本
        version = time.strftime("%Y%m%d-%H%M")

    remote_token = (
        os.environ.get("REMOTE_CTRL_TOKEN", "").strip()
        or str(load_config().get("remoteToken", "")).strip()
    )
    if not remote_token:
        remote_token = input("REMOTE_CTRL_TOKEN（管理令牌）: ").strip()
        if remote_token:
            save_config({**load_config(), "remoteToken": remote_token})
    if not remote_token:
        print(colorize("没有管理令牌，无法上传", "red"))
        return

    payload = file_path.read_bytes()
    digest = sha256_file(file_path)
    headers = {
        "Content-Type": "application/vnd.android.package-archive",
        "x-remote-token": remote_token,
        "x-version": version,
        "x-sha256": digest,
        "x-notes": urllib.parse.quote(notes, safe=""),
    }
    if force:
        headers["x-force"] = "true"
    if min_version:
        headers["x-min-version"] = min_version

    request = urllib.request.Request(
        f"{url}/api/updates/{app}",
        data=payload,
        headers=headers,
        method="POST",
    )

    print(colorize(f"上传 {file_path.name} → {app} v{version} ...", "gray"))
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            body = json.loads(response.read().decode("utf-8", errors="replace") or "{}")
    except urllib.error.HTTPError as error:
        detail = ""
        try:
            detail = error.read().decode("utf-8", errors="replace")
        except Exception:
            pass
        print(colorize(f"上传失败：HTTP {error.code} {detail}", "red"))
        return
    except Exception as error:  # noqa: BLE001
        print(colorize(f"上传失败：{error}", "red"))
        return

    manifest = body.get("manifest") or {}
    print(colorize("已发布：", "green"))
    print(f"  版本：{manifest.get('version', version)}")
    print(f"  大小：{manifest.get('size', len(payload))} 字节")
    print(f"  sha256：{manifest.get('sha256', digest)}")
    if manifest.get("url"):
        print(f"  下载：{manifest['url']}")


def run(url: str, verbose: bool):
    token = ""
    user = "guest"
    print(colorize("NextChat 管理控制台", "cyan"))
    print(colorize(f"服务端：{url}", "gray"))
    print(colorize("输入 help 或 ? 查看命令，exit 退出。", "gray"))

    while True:
        try:
            line = input(colorize(f"{user}> ", "green"))
        except (EOFError, KeyboardInterrupt):
            print()
            return

        command = line.strip()
        if not command:
            continue

        lowered = command.lower()

        # 发布 APK 更新：走 HTTP 传二进制，不经过控制台的文本协议
        if lowered.startswith("publish update"):
            publish_update(url, command[len("publish update") :].strip())
            continue

        if lowered in ("exit", "quit"):
            return
        if lowered in ("history clear", "history -c", "clear history"):
            try:
                import readline

                readline.clear_history()
            except Exception:
                pass
            print("已清空命令历史（带密码的命令不会进历史）")
            continue
        if lowered in ("clear", "cls"):
            os.system("cls" if os.name == "nt" else "clear")
            continue
        if lowered in ("help", "?"):
            print(HELP)
            continue

        # upload all <path>：把文件内容替换进去
        if lowered.startswith("upload all "):
            payload = read_upload_argument(command[len("upload all ") :])
            command = "upload all " + payload

        try:
            result = post(url, {"line": command}, token)
        except urllib.error.HTTPError as error:
            detail = ""
            try:
                detail = error.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            print(colorize(f"请求失败：HTTP {error.code} {detail}", "red"))
            continue
        except urllib.error.URLError as error:
            print(colorize(f"连不上服务端：{error.reason}", "red"))
            continue
        except Exception as error:  # noqa: BLE001
            print(colorize(f"执行出错：{error}", "red"))
            continue

        if verbose:
            print(colorize(json.dumps(result, ensure_ascii=False)[:500], "gray"))

        for text in result.get("lines", []):
            print(text)

        if result.get("download"):
            save_download(result["download"])

        if result.get("token"):
            token = result["token"]
            save_config({**load_config(), "lastUser": result.get("user", "")})
        if result.get("user") is not None:
            user = result["user"] or "guest"
        if result.get("user") == "" and result.get("role") is None:
            token = ""


def main():
    enable_ansi()
    parser = argparse.ArgumentParser(
        description="NextChat 管理控制台（命令行）",
        add_help=True,
    )
    parser.add_argument("--url", help="服务端地址，例如 https://xxx.up.railway.app")
    parser.add_argument("--verbose", action="store_true", help="打印原始响应，便于排查")
    parser.add_argument("--host", dest="url", help=argparse.SUPPRESS)
    args = parser.parse_args()

    url = normalize_url(args.url or os.environ.get("NEXTCHAT_URL", ""))
    if not url:
        url = ask_url()
    if not url:
        print(colorize("没有服务端地址，退出。", "red"))
        return 1

    try:
        run(url, args.verbose)
    except KeyboardInterrupt:
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
