# NextChat 管理控制台（命令行）

和网页版设置页里的「管理控制台」是**同一个接口**（`/api/console/exec`），命令的解析和执行都在服务端，所以两边行为一致。

## 环境准备

1. 服务端配好这几个环境变量（Railway 上填在 Variables）：

   ```bash
   UPSTASH_URL= / UPSTASH_TOKEN=     # 用户库存 nextchat-users
   AUTH_SECRET=                      # 会话签名密钥（也可用 REMOTE_CTRL_TOKEN 兜底）
   ```

2. 需要 Python 3.8+（Windows 安装时勾选 “Add python.exe to PATH”）。

## 启动

Windows 双击 `nextchat-console.bat`，或者：

```bash
python console.py --url https://your-app.up.railway.app
```

第一次输入地址后会记到 `%APPDATA%\nextchat-console.json`，以后直接双击即可。

## 第一次使用

```
guest> init
初始化完成。
管理员账号：admin    初始密码：Admin@123

guest> login admin Admin@123
登录成功：admin（管理员）

admin> set password 你的新密码
密码已修改

admin> add user alice alice-pass 5000
已添加用户 alice（每日额度 5000）
```

## 常用命令

| 命令 | 说明 |
|---|---|
| `init` | 初始化用户系统（只在没有用户时可用） |
| `login <user> <pwd>` | 登录 |
| `logout` | 退出登录 |
| `get limit` | 查看自己的每日额度 |
| `set password <pwd>` | 改自己的密码 |
| `add user <user> <pwd> [limit]` | 添加用户（默认 1000，`-1` 无限） |
| `get status` | 查看自己的登录时间与 IP（最近 10 条） |
| `get realtime [条数]` | 查看最近的实时聊天消息（默认 10，最多 50） |
| `send realtime <内容>` | 以当前账号发一条实时聊天消息 |
| `get timezone` | 查看当前时区（每日额度重置用） |
| `set timezone <±HH:MM>` | 设置时区，如 `+08:00`、`-01:00`（UTC-12:00 ~ UTC+14:00） |
| `set realtime save <分钟>` | 清理实时聊天里 X 分钟之前的消息和附件（1~999999） |
| `list user` | 列出用户、角色、额度、今日用量 |
| `list user status` | 列出所有用户的登录时间与 IP（管理员） |
| `get user <user>` | 查看单个用户 |
| `set user limit <user> <limit>` | 改额度（`-1` ~ `100000000`） |
| `set user password <user> <pwd>` | 改密码 |
| `set user enable\|disable <user>` | 启用 / 禁用 |
| `del user <user>` | 删除用户 |
| `download all` | 导出用户库 JSON 到当前目录 |
| `upload all <文件路径>` | 从 JSON 文件导入（覆盖） |

> `save` 是兼容命令：**所有修改都会实时写入数据库**，不需要手动提交。

## 说明

- 令牌只保存在本次进程内存里，关掉窗口就失效；重新打开需要再 `login`。
- 密码用 PBKDF2-SHA256 存哈希，导出文件里包含哈希，妥善保管。
- 普通用户只能改自己的密码、看自己的额度；管理员命令需要 `admin` 角色。
