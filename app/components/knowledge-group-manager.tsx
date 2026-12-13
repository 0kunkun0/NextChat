import React, { useMemo, useState } from "react";

import Locale from "../locales";
import { IconButton } from "./button";
import { List, ListItem, Modal, showConfirm, showToast } from "./ui-lib";
import ConfirmIcon from "../icons/confirm.svg";
import CancelIcon from "../icons/cancel.svg";
import { createPortalLayer } from "../utils/portal";
import { useKnowledgeStore } from "../store/knowledge";
import {
  DEFAULT_KNOWLEDGE_GROUP,
  listKnowledgeGroups,
  normalizeKnowledgeGroup,
} from "../utils/knowledge/groups";

/**
 * 知识库分组管理弹窗。
 *
 * 从「知识库」管理页用一个单独按钮打开：上面是现有分组（含名称与所含文档），
 * 点「编辑」把组和文档带进下面的表单；改好名称 / 文档后保存。
 * 这样分组不再平铺在知识库文档列表里，列表页只管导入 / 下载 / 删除。
 */

type Props = {
  onClose: () => void;
};

export function KnowledgeGroupManager(props: Props) {
  const store = useKnowledgeStore();
  const docs = store.docs;

  const groups = useMemo(() => listKnowledgeGroups(docs), [docs]);

  /** null = 新建分组；否则是正在编辑的组名 */
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const groupName = (group: string) =>
    group === DEFAULT_KNOWLEDGE_GROUP
      ? Locale.Settings.Knowledge.Group.DefaultName
      : group;

  const docsOfGroup = (group: string) =>
    docs.filter((doc) => normalizeKnowledgeGroup(doc.group) === group);

  const startNew = () => {
    setEditing(null);
    setName("");
    setChecked(new Set());
  };

  const startEdit = (group: string) => {
    setEditing(group);
    // 默认组的名字不预填（留空保存即回到默认），自定义组原样带出
    setName(group === DEFAULT_KNOWLEDGE_GROUP ? "" : group);
    setChecked(new Set(docsOfGroup(group).map((doc) => doc.id)));
  };

  const toggleDoc = (id: string, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const save = async () => {
    const target = normalizeKnowledgeGroup(name);
    if (checked.size === 0) {
      showToast(Locale.Settings.Knowledge.Group.NeedOneDoc);
      return;
    }
    if (editing === null && name.trim() === "") {
      showToast(Locale.Settings.Knowledge.Group.NeedName);
      return;
    }

    /** 一次应用：取消勾选的退回默认 + 选中的进目标组，避免重建两次索引 */
    const changes: Array<{ ids: string[]; group: string }> = [];
    if (editing !== null) {
      const removed = docsOfGroup(editing)
        .map((doc) => doc.id)
        .filter((id) => !checked.has(id));
      if (removed.length > 0)
        changes.push({ ids: removed, group: DEFAULT_KNOWLEDGE_GROUP });
    }
    changes.push({ ids: [...checked], group: target });
    await store.applyGroups(changes);
    showToast(Locale.Settings.Knowledge.Group.Saved(groupName(target)));
    startNew();
  };

  const removeGroup = async (group: string) => {
    const count = docsOfGroup(group).length;
    if (
      !(await showConfirm(
        Locale.Settings.Knowledge.Group.DeleteConfirm(groupName(group), count),
      ))
    )
      return;
    await store.setGroup(
      docsOfGroup(group).map((doc) => doc.id),
      DEFAULT_KNOWLEDGE_GROUP,
    );
    if (editing === group) startNew();
  };

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Settings.Knowledge.Group.ModalTitle}
        onClose={props.onClose}
        defaultMax
        actions={[
          <IconButton
            key="cancel"
            text={Locale.Chat.Knowledge.PreviewCancel}
            icon={<CancelIcon />}
            onClick={props.onClose}
          />,
          <IconButton
            key="save"
            type="primary"
            text={Locale.Settings.Knowledge.Group.Save}
            icon={<ConfirmIcon />}
            onClick={() => void save()}
          />,
        ]}
      >
        <div className="knowledge-groups">
          <div className="knowledge-picker-hint">
            {Locale.Settings.Knowledge.Group.ModalSubTitle}
          </div>

          <List>
            {groups.map((group) => {
              const groupDocs = docsOfGroup(group);
              return (
                <ListItem
                  key={group}
                  title={groupName(group)}
                  subTitle={Locale.Settings.Knowledge.Group.DocCount(
                    groupDocs.length,
                  )}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="knowledge-groups-docnames">
                      {groupDocs.map((doc) => doc.name).join("、")}
                    </span>
                    <IconButton
                      text={Locale.Settings.Knowledge.Group.Edit}
                      onClick={() => startEdit(group)}
                    />
                    {group !== DEFAULT_KNOWLEDGE_GROUP && (
                      <IconButton
                        text={Locale.Settings.Knowledge.Group.Delete}
                        onClick={() => void removeGroup(group)}
                      />
                    )}
                  </div>
                </ListItem>
              );
            })}
          </List>

          <List>
            <ListItem
              title={
                editing === null
                  ? Locale.Settings.Knowledge.Group.NewGroup
                  : Locale.Settings.Knowledge.Group.EditGroup(
                      groupName(editing),
                    )
              }
              subTitle={Locale.Settings.Knowledge.Group.FormHint}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  value={name}
                  placeholder={Locale.Settings.Knowledge.Group.NamePlaceholder}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
                {editing !== null && (
                  <IconButton
                    text={Locale.Settings.Knowledge.Group.CancelEdit}
                    onClick={startNew}
                  />
                )}
              </div>
            </ListItem>
            <ListItem title={Locale.Settings.Knowledge.Group.SelectDocs}>
              <div className="knowledge-groups-docs">
                {docs.map((doc) => (
                  <label key={doc.id} className="knowledge-groups-doc">
                    <input
                      type="checkbox"
                      checked={checked.has(doc.id)}
                      onChange={(e) =>
                        toggleDoc(doc.id, e.currentTarget.checked)
                      }
                    />
                    <span>{doc.name}</span>
                    {normalizeKnowledgeGroup(doc.group) !==
                      DEFAULT_KNOWLEDGE_GROUP && (
                      <span className="knowledge-groups-doc-group">
                        {groupName(normalizeKnowledgeGroup(doc.group))}
                      </span>
                    )}
                  </label>
                ))}
                {docs.length === 0 && (
                  <div className="knowledge-picker-empty">
                    {Locale.Settings.Knowledge.Empty}
                  </div>
                )}
              </div>
            </ListItem>
          </List>
        </div>
      </Modal>
    </div>
  );
}

/** 命令式打开分组管理弹窗 */
export function showKnowledgeGroupManager(): Promise<void> {
  const layer = createPortalLayer();
  return new Promise<void>((resolve) => {
    const close = () => {
      layer.destroy();
      resolve();
    };
    layer.root.render(<KnowledgeGroupManager onClose={close} />);
  });
}
