import React, { useEffect, useMemo, useRef, useState } from "react";

import Locale from "../locales";
import { useKnowledgeStore } from "../store/knowledge";
import {
  DEFAULT_KNOWLEDGE_GROUP,
  listKnowledgeGroups,
  normalizeKnowledgeGroup,
} from "../utils/knowledge/groups";
import { consumeSelectionRemap } from "../utils/knowledge/store";
import { useChatStore } from "../store/chat";
import {
  findAffectedSessions,
  formatAffectedTopics,
  stripDocReferences,
} from "../utils/knowledge/affected";
import { IconButton } from "./button";
import { List, ListItem, Select, showConfirm, showToast } from "./ui-lib";
import { useAppConfig } from "../store";
import AddIcon from "../icons/add.svg";
import DeleteIcon from "../icons/delete.svg";
import UploadIcon from "../icons/upload.svg";
import DownloadIcon from "../icons/download.svg";

/**
 * 知识库管理（弹窗内容）：导入 Markdown、查看统计、删除文档。
 *
 * 知识库存在本机 IndexedDB；如果开启了云同步，会作为额外 store 一起上传
 * （见 utils/knowledge/sync.ts）。
 */
export function KnowledgeSettingsSection() {
  const store = useKnowledgeStore();
  const chatStore = useChatStore();
  const appConfig = useAppConfig();
  const inputRef = useRef<HTMLInputElement>(null);

  /** 批量改分组时勾选的文档 */
  const [checkedDocs, setCheckedDocs] = useState<Set<string>>(new Set());
  const [batchGroup, setBatchGroup] = useState("");

  useEffect(() => {
    store.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalSections = store.docs.reduce((sum, doc) => sum + doc.chunks, 0);
  const totalChars = store.docs.reduce((sum, doc) => sum + doc.chars, 0);

  const groups = useMemo(() => listKnowledgeGroups(store.docs), [store.docs]);
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const doc of store.docs) {
      const g = normalizeKnowledgeGroup(doc.group);
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return counts;
  }, [store.docs]);

  /** 显示分组名：default 按界面语言显示「默认」/「Default」 */
  const groupName = (group: string) =>
    group === DEFAULT_KNOWLEDGE_GROUP
      ? Locale.Settings.Knowledge.Group.DefaultName
      : group;

  const toggleDoc = (id: string, checked: boolean) => {
    setCheckedDocs((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  /** 文档被删掉后，把它从批量勾选里移除，避免「应用到 1 个文档」点了没反应 */
  const dropChecked = (ids: string[]) => {
    const target = new Set(ids);
    setCheckedDocs((prev) => {
      const next = new Set([...prev].filter((id) => !target.has(id)));
      return next.size === prev.size ? prev : next;
    });
  };

  const applyBatchGroup = async () => {
    if (checkedDocs.size === 0) {
      showToast(Locale.Settings.Knowledge.Group.BatchNeedSelect);
      return;
    }
    const changed = await store.setGroup([...checkedDocs], batchGroup);
    if (changed > 0) {
      setCheckedDocs(new Set());
      setBatchGroup("");
    }
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const { imported, chunks } = await store.importFiles(files);

    /**
     * 重新导入 = 更新：内容改过的章节 id 会变，这里把旧勾选映射到新 id，
     * 不让用户「一更新勾选就全没了」。
     */
    const remap = consumeSelectionRemap();
    if (Object.keys(remap).length > 0) {
      chatStore.remapKnowledgeSelections(remap);
    }

    if (imported > 0) {
      showToast(Locale.Settings.Knowledge.Imported(imported, chunks));
    }
  };

  /**
   * 删除前先查「哪些对话引用过这份文档」，提示之后再删。
   *
   * 删完还要把那些对话里失效的引用清掉：否则消息上会留下指向不存在片段的
   * 标记，发送时也会白跑一次检索。
   */
  const handleRemoveDoc = async (docId: string, docName: string) => {
    const affected = findAffectedSessions(chatStore.sessions, [docId]);
    const confirmed = await showConfirm(
      affected.length > 0
        ? Locale.Settings.Knowledge.RemoveAffected(
            docName,
            affected.length,
            formatAffectedTopics(affected),
          )
        : Locale.Settings.Knowledge.RemoveConfirm(docName),
    );
    if (!confirmed) return;

    await store.remove(docId);
    dropChecked([docId]);
    if (affected.length > 0) {
      cleanReferences([docId]);
      showToast(Locale.Settings.Knowledge.CleanedReferences(affected.length));
    }
  };

  /** 清空知识库：同样先提示影响的对话，再删引用 */
  const handleClearAll = async () => {
    const docIds = store.docs.map((doc) => doc.id);
    const affected = findAffectedSessions(chatStore.sessions, docIds);
    const confirmed = await showConfirm(
      affected.length > 0
        ? Locale.Settings.Knowledge.ClearAllAffected(
            affected.length,
            formatAffectedTopics(affected),
          )
        : Locale.Settings.Knowledge.ClearAllConfirm,
    );
    if (!confirmed) return;

    await store.clear();
    dropChecked(store.docs.map((doc) => doc.id));
    if (affected.length > 0) {
      cleanReferences(docIds);
    }
  };

  /** 把会话里属于这些文档的引用 / 勾选片段清掉 */
  const cleanReferences = (docIds: string[]) => {
    chatStore.update((state) => {
      for (const session of state.sessions) {
        const result = stripDocReferences(session, docIds);
        if (result.removedSections > 0 || result.removedPinned > 0) {
          // 替换数组引用，让消息列表和标记重新渲染
          session.messages = session.messages.concat();
        }
      }
    });
  };

  return (
    <List>
      <ListItem
        title={
          store.docs.length === 0
            ? Locale.Settings.Knowledge.Empty
            : Locale.Settings.Knowledge.Stats(
                store.docs.length,
                totalSections,
                totalChars,
              )
        }
        subTitle={Locale.Settings.Knowledge.LocalOnly}
      >
        <div style={{ display: "flex", gap: 8 }}>
          <IconButton
            icon={<UploadIcon />}
            text={
              store.importing
                ? Locale.Settings.Knowledge.Importing
                : Locale.Settings.Knowledge.Import
            }
            disabled={store.importing}
            onClick={() => inputRef.current?.click()}
          />
          {store.docs.length > 0 && (
            <IconButton
              icon={<DeleteIcon />}
              text={Locale.Settings.Knowledge.ClearAll}
              onClick={() => void handleClearAll()}
            />
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".md,.markdown,.mdx,.txt"
          style={{ display: "none" }}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            void handleFiles(files);
          }}
        />
      </ListItem>

      <ListItem
        title={Locale.Settings.Knowledge.InjectMode.Title}
        subTitle={Locale.Settings.Knowledge.InjectMode.SubTitle}
      >
        <Select
          value={appConfig.knowledgeInjectMode ?? "system"}
          onChange={(e) => {
            const value = e.currentTarget.value === "user" ? "user" : "system";
            useAppConfig.getState().update((config) => {
              config.knowledgeInjectMode = value;
            });
          }}
        >
          <option value="system">
            {Locale.Settings.Knowledge.InjectMode.System}
          </option>
          <option value="user">
            {Locale.Settings.Knowledge.InjectMode.User}
          </option>
        </Select>
      </ListItem>

      {store.docs.length > 0 && (
        <>
          <ListItem
            title={Locale.Settings.Knowledge.Group.Title}
            subTitle={Locale.Settings.Knowledge.Group.SubTitle}
          >
            <span>
              {Locale.Settings.Knowledge.Group.Summary(
                groups.length,
                store.docs.length,
              )}
            </span>
          </ListItem>

          {/* 各分组的文档数量，方便一眼看出分到哪些组 */}
          <ListItem
            subTitle={groups
              .map((g) =>
                Locale.Settings.Knowledge.Group.GroupCount(
                  groupName(g),
                  groupCounts.get(g) ?? 0,
                ),
              )
              .join(" · ")}
          >
            <datalist id="knowledge-groups">
              {groups.map((g) => (
                <option key={g} value={g}></option>
              ))}
            </datalist>
          </ListItem>

          {/* 勾选多个文档后，统一设置一个分组 */}
          <ListItem
            subTitle={
              checkedDocs.size > 0
                ? Locale.Settings.Knowledge.Group.BatchApply(checkedDocs.size)
                : Locale.Settings.Knowledge.Group.BatchNeedSelect
            }
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                list="knowledge-groups"
                type="text"
                value={batchGroup}
                placeholder={Locale.Settings.Knowledge.Group.BatchPlaceholder}
                onChange={(e) => setBatchGroup(e.currentTarget.value)}
              />
              <IconButton
                text={Locale.Settings.Knowledge.Group.BatchApply(
                  checkedDocs.size,
                )}
                onClick={() => void applyBatchGroup()}
              />
            </div>
          </ListItem>
        </>
      )}

      {store.docs.map((doc) => {
        const group = normalizeKnowledgeGroup(doc.group);
        return (
          <ListItem
            key={doc.id}
            title={doc.name}
            subTitle={Locale.Settings.Knowledge.DocInfo(doc.chunks, doc.chars)}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {/* 勾选 + 单独改分组（输入已有组名或新组名，回车 / 失焦生效） */}
              <input
                type="checkbox"
                aria-label={doc.name}
                checked={checkedDocs.has(doc.id)}
                onChange={(e) => toggleDoc(doc.id, e.currentTarget.checked)}
              />
              <input
                key={`${doc.id}:${group}`}
                list="knowledge-groups"
                type="text"
                aria-label={Locale.Settings.Knowledge.Group.DocGroupLabel}
                title={Locale.Settings.Knowledge.Group.DocGroupLabel}
                defaultValue={group === DEFAULT_KNOWLEDGE_GROUP ? "" : group}
                placeholder={groupName(DEFAULT_KNOWLEDGE_GROUP)}
                style={{ width: "8em" }}
                onBlur={(e) => {
                  const next = e.currentTarget.value;
                  if (normalizeKnowledgeGroup(next) !== group) {
                    void store.setGroup([doc.id], next);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
              {/* 下载原始 Markdown：以前只能导出全部数据才能看到原文 */}
              <IconButton
                icon={<DownloadIcon />}
                text={Locale.Settings.Knowledge.Download}
                onClick={() => void store.downloadDoc(doc.id, doc.name)}
              />
              <IconButton
                icon={<DeleteIcon />}
                text={Locale.Settings.Knowledge.Remove}
                onClick={() => void handleRemoveDoc(doc.id, doc.name)}
              />
            </div>
          </ListItem>
        );
      })}

      {store.docs.length === 0 && (
        <ListItem
          title={Locale.Settings.Knowledge.EmptyHintTitle}
          subTitle={Locale.Settings.Knowledge.EmptyHintSubTitle}
        >
          <IconButton
            icon={<AddIcon />}
            text={Locale.Settings.Knowledge.Import}
            onClick={() => inputRef.current?.click()}
          />
        </ListItem>
      )}
    </List>
  );
}
