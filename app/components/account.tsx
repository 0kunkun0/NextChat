import { useEffect, useState } from "react";

import Locale from "../locales";
import { useAuthStore } from "../store/auth";
import { IconButton } from "./button";
import { Modal, PasswordInput, showToast } from "./ui-lib";
import ConfirmIcon from "../icons/confirm.svg";
import CancelIcon from "../icons/cancel.svg";

/**
 * 账号设置弹窗：登录 / 登出 + 当天配额展示。
 *
 * 账号数据在服务端（Upstash 的 `nextchat-users`），这里只负责输入与展示；
 * 真正的额度判定在服务端转发请求之前做。
 */
export function AccountModal(props: { onClose: () => void }) {
  const auth = useAuthStore();
  const [username, setUsername] = useState(auth.username ?? "");
  const [password, setPassword] = useState("");

  useEffect(() => {
    void auth.refresh();
    // 打开弹窗时刷新一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async () => {
    if (!username.trim() || !password) {
      showToast(Locale.Settings.Account.Empty);
      return;
    }
    const result = await auth.login(username.trim(), password);
    if (result.ok) {
      setPassword("");
      showToast(Locale.Settings.Account.LoginSuccess);
    } else {
      showToast(
        result.error === "server-not-configured"
          ? Locale.Settings.Account.ServerNotConfigured
          : Locale.Settings.Account.LoginFailed,
      );
    }
  };

  const quotaText = () => {
    if (auth.storageUnavailable) return Locale.Settings.Account.NoQuota;
    if (auth.limit === -1) return Locale.Settings.Account.Unlimited;
    const reset = auth.resetAt ? new Date(auth.resetAt).toLocaleString() : "-";
    return Locale.Settings.Account.Quota(auth.used, auth.limit, reset);
  };

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Settings.Account.Title}
        onClose={props.onClose}
        actions={
          auth.username
            ? [
                <IconButton
                  key="logout"
                  icon={<CancelIcon />}
                  text={Locale.Settings.Account.Logout}
                  onClick={async () => {
                    await auth.logout();
                    setUsername("");
                    props.onClose();
                  }}
                />,
              ]
            : [
                <IconButton
                  key="cancel"
                  icon={<CancelIcon />}
                  text={Locale.UI.Cancel}
                  onClick={props.onClose}
                />,
                <IconButton
                  key="login"
                  type="primary"
                  icon={<ConfirmIcon />}
                  text={Locale.Settings.Account.Login}
                  onClick={() => void submit()}
                />,
              ]
        }
      >
        <div className="account-modal">
          <div className="account-status">
            {auth.username
              ? Locale.Settings.Account.LoggedInAs(auth.username)
              : Locale.Settings.Account.NotLoggedIn}
          </div>

          {!auth.username && (
            <>
              <input
                type="text"
                className="account-input"
                placeholder={Locale.Settings.Account.UsernamePlaceholder}
                value={username}
                onChange={(e) => setUsername(e.currentTarget.value)}
              />
              <PasswordInput
                value={password}
                placeholder={Locale.Settings.Account.PasswordPlaceholder}
                onChange={(e) => setPassword(e.currentTarget.value)}
              />
            </>
          )}

          <div className="account-quota">{quotaText()}</div>

          <div className="account-hint">{Locale.Settings.Account.Hint}</div>
        </div>
      </Modal>
    </div>
  );
}
