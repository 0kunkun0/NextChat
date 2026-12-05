import React, { useRef, useState } from "react";

import Locale from "../locales";
import { useChatStore } from "../store/chat";
import { List, ListItem, showToast } from "./ui-lib";
import { IconButton } from "./button";
import UploadIcon from "../icons/upload.svg";
import { ImportSessionPicker } from "./import-session-picker";
import {
  MAX_IMPORT_BYTES,
  parseDeepseekExport,
  stripOverlappingPrefix,
  type ImportedConversation,
} from "../utils/deepseek-import";

/**
 * 导入 DeepSeek 官网导出的会话（`deepseek_data-*.zip`）。
 *
 * 流程：选文件 → 本地解析 → **弹窗勾选要导入哪些会话**（置顶的在最上面，
 * 其余按更新时间倒序，默认全选）→ 只把勾选的追加到会话列表末尾。
 * 全程在浏览器本地完成，不上传服务器。
 */
export function DeepseekImportSection() {
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<ImportedConversation[] | null>(
    null,
  );
  /** 解析时被跳过（损坏 / 已被过滤）的条数，用于最后汇总 */
  const [skippedCount, setSkippedCount] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (file.size > MAX_IMPORT_BYTES) {
      showToast(
        Locale.Settings.DeepseekImport.Failed(
          Locale.Settings.DeepseekImport.TooLarge,
        ),
      );
      return;
    }

    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { imported, skipped } = parseDeepseekExport(bytes);

      if (imported.length === 0) {
        showToast(Locale.Settings.DeepseekImport.NoImportable(skipped.length));
        return;
      }

      /**
       * 同标题的会话不再直接丢弃，而是**追加**到已有会话末尾。
       *
       * 典型场景：一段对话先在老版本导出，接着聊了很久又导出一次；
       * 先导入老版本再导入新版本，新内容就会接在老对话后面
       * （和旧内容重复的部分会自动去掉）。
       */
      const existingTopics = new Set(
        useChatStore.getState().sessions.map((session) => session.topic),
      );

      const available = imported.map((item) =>
        existingTopics.has(item.title)
          ? {
              ...item,
              title: `${item.title}${Locale.Settings.DeepseekImport.AppendSuffix}`,
            }
          : item,
      );

      // 提示里额外算上被跳过的（损坏 / 无内容）会话
      setSkippedCount(skipped.length);
      setCandidates(available);
    } catch (e: any) {
      const reason = String(e?.message ?? e);
      showToast(
        Locale.Settings.DeepseekImport.Failed(
          Locale.Settings.DeepseekImport.Reason(reason),
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const finishImport = (picked: ImportedConversation[]) => {
    if (!candidates) return;
    if (picked.length === 0) {
      showToast(Locale.Settings.DeepseekImport.NoneSelected);
      return;
    }

    const snapshot = useChatStore.getState().sessions;
    const indexByTopic = new Map<string, number>();
    snapshot.forEach((session, index) => {
      if (!indexByTopic.has(session.topic))
        indexByTopic.set(session.topic, index);
    });

    const appended: { index: number; count: number }[] = [];
    const fresh: ImportedConversation[] = [];

    for (const item of picked) {
      const target = indexByTopic.get(item.session.topic);
      if (target === undefined) {
        fresh.push(item);
      } else {
        appended.push({ index: target, count: item.session.messages.length });
      }
    }

    const startIndex = snapshot.length;
    useChatStore.setState((state) => {
      const sessions = [...state.sessions];

      // 追加：去掉和已有会话尾部重叠的部分，只接新内容
      for (const item of picked) {
        const target = indexByTopic.get(item.session.topic);
        if (target === undefined) continue;

        const existing = sessions[target];
        const extra = stripOverlappingPrefix(
          existing.messages,
          item.session.messages,
        );
        if (extra.length === 0) continue;

        sessions[target] = {
          ...existing,
          messages: [...existing.messages, ...extra],
          lastUpdate: Date.now(),
        };
      }

      return {
        sessions: [...sessions, ...fresh.map((item) => item.session)],
        // 优先选中新导入的会话；只追加时停在被追加的那个
        currentSessionIndex:
          fresh.length > 0
            ? startIndex
            : appended.length > 0
            ? appended[0].index
            : state.currentSessionIndex,
      };
    });

    showToast(
      Locale.Settings.DeepseekImport.Success(
        picked.length,
        skippedCount + (candidates.length - picked.length),
      ),
    );
    if (appended.length > 0) {
      showToast(Locale.Settings.DeepseekImport.Appended(appended.length));
    }
    setCandidates(null);
  };

  return (
    <>
      <List>
        <ListItem
          title={Locale.Settings.DeepseekImport.Title}
          subTitle={Locale.Settings.DeepseekImport.SubTitle}
        >
          <IconButton
            icon={<UploadIcon />}
            text={
              busy
                ? Locale.Settings.DeepseekImport.Importing
                : Locale.Settings.DeepseekImport.Button
            }
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          />
          <input
            ref={inputRef}
            type="file"
            accept=".zip,.json,application/zip,application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) handleFile(file);
            }}
          />
        </ListItem>
      </List>

      {candidates && (
        <ImportSessionPicker
          candidates={candidates}
          onCancel={() => setCandidates(null)}
          onImport={finishImport}
        />
      )}
    </>
  );
}
