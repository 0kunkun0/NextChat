import React, { useMemo, useState } from "react";

import Locale from "../locales";
import { IconButton } from "./button";
import { Modal } from "./ui-lib";
import ConfirmIcon from "../icons/confirm.svg";
import CancelIcon from "../icons/cancel.svg";
import { createPortalLayer } from "../utils/portal";
import type { KnowledgeChunk } from "../utils/knowledge/retrieval";
import { highlightParts, previewOf } from "../utils/knowledge/preview";
import {
  DEFAULT_KNOWLEDGE_GROUP,
  listKnowledgeGroups,
  normalizeKnowledgeGroup,
} from "../utils/knowledge/groups";

/**
 * 「选择本次使用的知识库片段」弹窗。
 *
 * 为什么需要手动选：文档标题经常是「概述」「常见用法」这种泛化标题，
 * 光看标题选不准，所以每行都带上正文预览；也支持按关键字 / 文档名过滤。
 */

const PAGE_SIZE = 40;

type PickerProps = {
  sections: KnowledgeChunk[];
  selected: string[];
  /** 会话里选中的分组（用于默认筛选） */
  groups?: string[];
  onCancel: () => void;
  onConfirm: (ids: string[]) => void;
};

export function KnowledgeSectionPicker(props: PickerProps) {
  const { sections } = props;
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(props.selected),
  );
  const [keyword, setKeyword] = useState("");
  const [docFilter, setDocFilter] = useState("");
  // 会话只选了一个分组时才默认按它筛选；多选 / 未选都显示全部分组
  const [groupFilter, setGroupFilter] = useState(
    props.groups?.length === 1 ? props.groups[0] : "",
  );
  const [visible, setVisible] = useState(PAGE_SIZE);

  const groups = useMemo(() => listKnowledgeGroups(sections), [sections]);

  const docs = useMemo(() => {
    const names = new Map<string, number>();
    for (const section of sections) {
      if (groupFilter && normalizeKnowledgeGroup(section.group) !== groupFilter)
        continue;
      names.set(section.docName, (names.get(section.docName) ?? 0) + 1);
    }
    return [...names.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [sections, groupFilter]);

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return sections.filter((section) => {
      if (groupFilter && normalizeKnowledgeGroup(section.group) !== groupFilter)
        return false;
      if (docFilter && section.docName !== docFilter) return false;
      if (!needle) return true;
      return (
        section.headingPath.toLowerCase().includes(needle) ||
        section.docName.toLowerCase().includes(needle) ||
        section.text.toLowerCase().includes(needle)
      );
    });
  }, [sections, keyword, docFilter, groupFilter]);

  const shown = filtered.slice(0, visible);

  /** 勾选里有多少条在当前知识库里已经找不到（文档被删/重新导入） */
  const staleSelected = useMemo(() => {
    if (selected.size === 0) return 0;
    const ids = new Set(sections.map((section) => section.id));
    let count = 0;
    for (const id of selected) {
      if (!ids.has(id)) count += 1;
    }
    return count;
  }, [selected, sections]);

  /** 已选片段的 token 估算：选多了心里有数 */
  const selectedTokens = useMemo(() => {
    if (selected.size === 0) return 0;
    return sections.reduce(
      (sum, section) =>
        selected.has(section.id) ? sum + section.estTokens : sum,
      0,
    );
  }, [sections, selected]);

  const toggle = (id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <div className="modal-mask">
      <Modal
        title={Locale.Chat.Knowledge.PickTitle}
        onClose={props.onCancel}
        defaultMax
        actions={[
          <IconButton
            key="cancel"
            text={Locale.Chat.Knowledge.PreviewCancel}
            icon={<CancelIcon />}
            onClick={props.onCancel}
          />,
          <IconButton
            key="ok"
            type="primary"
            text={Locale.Chat.Knowledge.PickConfirm(selected.size)}
            icon={<ConfirmIcon />}
            onClick={() => props.onConfirm([...selected])}
          />,
        ]}
      >
        <div className="knowledge-picker">
          <div className="knowledge-picker-hint">
            {Locale.Chat.Knowledge.PickHint}
          </div>

          <div className="knowledge-picker-filters">
            <input
              className="knowledge-picker-search"
              value={keyword}
              placeholder={Locale.Chat.Knowledge.PickSearchPlaceholder}
              onChange={(e) => {
                setKeyword(e.currentTarget.value);
                setVisible(PAGE_SIZE);
              }}
            />
            {groups.length > 0 && (
              <select
                className="knowledge-picker-doc"
                value={groupFilter}
                onChange={(e) => {
                  setGroupFilter(e.currentTarget.value);
                  // 切分组后原文档可能不在新组里，清掉文档筛选避免误以为「没有片段」
                  setDocFilter("");
                  setVisible(PAGE_SIZE);
                }}
              >
                <option value="">{Locale.Chat.Knowledge.PickAllGroups}</option>
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {g === DEFAULT_KNOWLEDGE_GROUP
                      ? Locale.Settings.Knowledge.Group.DefaultName
                      : g}
                  </option>
                ))}
              </select>
            )}
            <select
              className="knowledge-picker-doc"
              value={docFilter}
              onChange={(e) => {
                setDocFilter(e.currentTarget.value);
                setVisible(PAGE_SIZE);
              }}
            >
              <option value="">
                {Locale.Chat.Knowledge.PickAllDocs(docs.length)}
              </option>
              {docs.map(([name, count]) => (
                <option key={name} value={name}>
                  {name}（{count}）
                </option>
              ))}
            </select>
          </div>

          <div className="knowledge-picker-actions">
            <span className="knowledge-picker-count">
              {Locale.Chat.Knowledge.PickSelected(
                selected.size,
                sections.length,
              )}
              {selectedTokens > 0
                ? ` · ${Locale.Chat.Knowledge.PickTokens(selectedTokens)}`
                : ""}
              {staleSelected > 0
                ? ` · ${Locale.Chat.Knowledge.PickStale(staleSelected)}`
                : ""}
            </span>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="knowledge-picker-link"
            >
              {Locale.Chat.Knowledge.PickSelectNone}
            </button>
            <button
              type="button"
              onClick={() =>
                /**
                 * 全选当前筛选结果。
                 *
                 * 以前这里写死 `slice(0, 500)`：知识库大了以后最多只能选 500 节，
                 * 再多就"装不下"了（而且按钮上显示的数字和实际选中数对不上）。
                 * 注入时还有 token 预算兜底（PINNED_BUDGET_TOKENS），不会真的把
                 * 整库塞进上下文，所以这里不再限制条数。
                 */
                setSelected(new Set(filtered.map((s) => s.id)))
              }
              className="knowledge-picker-link"
            >
              {Locale.Chat.Knowledge.PickSelectFiltered(filtered.length)}
            </button>
          </div>

          {/* 已勾选条目清单：token 超预算时能看到都是哪些片段占的，逐条移除 */}
          <div className="knowledge-picker-selected">
            <div className="knowledge-picker-selected-title">
              {Locale.Chat.Knowledge.PickSelectedList}
            </div>
            {selected.size === 0 ? (
              <div className="knowledge-picker-empty">
                {Locale.Chat.Knowledge.PickSelectedEmpty}
              </div>
            ) : (
              <div className="knowledge-picker-selected-list">
                {sections
                  .filter((section) => selected.has(section.id))
                  .map((section) => (
                    <div
                      key={section.id}
                      className="knowledge-picker-selected-item"
                    >
                      <span className="knowledge-picker-selected-name">
                        {section.docName} /{" "}
                        {section.headingPath || section.heading}
                      </span>
                      <span className="knowledge-picker-selected-tokens">
                        {Locale.Chat.Knowledge.PickTokens(section.estTokens)}
                      </span>
                      <button
                        type="button"
                        className="knowledge-picker-link"
                        onClick={() => toggle(section.id, false)}
                      >
                        {Locale.Chat.Knowledge.PickRemoveOne}
                      </button>
                    </div>
                  ))}
                {/* 已失效的勾选（文档被删 / 重新导入）也列出来，方便清掉 */}
                {[...selected]
                  .filter((id) => !sections.some((s) => s.id === id))
                  .map((id) => (
                    <div
                      key={id}
                      className="knowledge-picker-selected-item is-stale"
                    >
                      <span className="knowledge-picker-selected-name">
                        {id}
                      </span>
                      <span className="knowledge-picker-selected-tokens">
                        {Locale.Chat.Knowledge.PickStale(1)}
                      </span>
                      <button
                        type="button"
                        className="knowledge-picker-link"
                        onClick={() => toggle(id, false)}
                      >
                        {Locale.Chat.Knowledge.PickRemoveOne}
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div className="knowledge-picker-list">
            {shown.map((section) => {
              const checked = selected.has(section.id);
              return (
                <label
                  key={section.id}
                  className={`knowledge-picker-row${
                    checked ? " is-checked" : ""
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      toggle(section.id, e.currentTarget.checked)
                    }
                  />
                  <span className="knowledge-picker-body">
                    <span className="knowledge-picker-title">
                      <Highlight
                        text={section.headingPath || section.heading}
                        keyword={keyword}
                      />
                    </span>
                    <span className="knowledge-picker-meta">
                      {section.docName} · {section.chars} 字
                      {section.codeBlocks > 0
                        ? ` · ${section.codeBlocks} 个代码块`
                        : ""}
                    </span>
                    <span className="knowledge-picker-preview">
                      {/* 预览从命中处截取，并把关键字标出来 */}
                      <Highlight
                        text={previewOf(section, keyword)}
                        keyword={keyword}
                      />
                    </span>
                  </span>
                </label>
              );
            })}

            {shown.length === 0 && (
              <div className="knowledge-picker-empty">
                {Locale.Chat.Knowledge.PickNoMatch}
              </div>
            )}

            {filtered.length > shown.length && (
              <button
                type="button"
                className="knowledge-picker-link knowledge-picker-more"
                onClick={() => setVisible((n) => n + PAGE_SIZE)}
              >
                {Locale.Chat.Knowledge.PickMore(filtered.length - shown.length)}
              </button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** 把关键字命中处渲染成 <mark> */
function Highlight(props: { text: string; keyword: string }) {
  const parts = highlightParts(props.text, props.keyword);
  return (
    <>
      {parts.map((part, index) =>
        part.hit ? (
          <mark key={index} className="knowledge-picker-hit">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}
/** 命令式调用：返回选中的片段 id（取消返回 null） */
export function showKnowledgeSectionPicker(options: {
  sections: KnowledgeChunk[];
  selected: string[];
  groups?: string[];
}): Promise<string[] | null> {
  const layer = createPortalLayer();
  return new Promise<string[] | null>((resolve) => {
    const finish = (value: string[] | null) => {
      layer.destroy();
      resolve(value);
    };
    layer.root.render(
      <KnowledgeSectionPicker
        sections={options.sections}
        selected={options.selected}
        groups={options.groups}
        onCancel={() => finish(null)}
        onConfirm={(ids) => finish(ids)}
      />,
    );
  });
}
