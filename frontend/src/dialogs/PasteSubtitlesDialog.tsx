/**
 * 粘贴字幕导入。
 *
 * 与老页面（static/app.js 的 #paste-form，已删除）唯一的功能差异：**前端先认一遍
 * SRT / VTT**。服务端的 `parse_transcript_text` 只接受「时间戳 + 文字」的纯文本，
 * 把一个 .srt 文件原样粘进去必然拿到「没找到时间戳…」——而屏幕上明明全是
 * 时间戳。识别出来之后走 `segments` 那条后端分支（normalize_segments），
 * 纯文本仍然原样交给服务端，两条路都不动后端一行代码。
 *
 * 重复导入是 **200 + duplicate:true**，不是错误：提示照抄后端的 message，
 * 并给一条通往原任务的路（与 Composer 的 duplicate 分支同一个处理方式）。
 */
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { taskPath } from "../app/navigation";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { useToast } from "../components/Toast";
import { PuzzleIcon } from "../design/icons";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { DUPLICATE_TASK_ACTION, DUPLICATE_TASK_TITLE, importTranscript } from "../api/tasks";
import { invalidateWorkbench, type CreatedKind } from "../workbench/useTasks";
import { parseSubtitles, subtitleHint } from "./subtitles";
import styles from "./dialogs.module.css";

const PLACEHOLDER = "0:00 大家好\n0:07 今天讲设计隔离…";

export interface PasteSubtitlesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (taskId: string, kind?: CreatedKind) => void;
  /** 「用扩展直接导入」那条入口。 */
  onOpenExtension: () => void;
}

export function PasteSubtitlesDialog({
  open,
  onOpenChange,
  onCreated,
  onOpenExtension,
}: PasteSubtitlesDialogProps) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  // 这个组件常驻挂载（只有 open 在切），所以上一次那条红色 detail 会跨越一次
  // 开关活下来。草稿留着是好事（重开还能接着改），但一条已经不成立的报错留在
  // 那里只会让人以为这次也失败了。
  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const parse = parseSubtitles(text);

  const submit = useAsyncAction(
    async () => {
      setError(null);
      if (!text.trim()) throw new Error("请先粘贴字幕文字记录");
      // 认出结构就送 segments，否则原样把文本交给服务端解析。
      return importTranscript({
        url,
        title,
        ...(parse.segments.length > 0 ? { segments: parse.segments } : { text }),
      });
    },
    {
      silent: true,
      onSuccess: (result) => {
        invalidateWorkbench(client);
        if (result.duplicate) {
          /* 「已有任务」的说法与 Composer 那条**逐字一致**：同一件事在两个
             入口原来一处说「已直接复用」、一处说「已为你打开原任务」，
             用户要挨个试才知道是不是同一回事。出路也统一成 toast 上的
             那一颗动作按钮，不再是描述里一个字号更小的裸链接——那条链接
             在触屏上只有一行文字那么高，够不着 44px。 */
          toast.show({
            title: DUPLICATE_TASK_TITLE,
            description: result.message ?? "这个链接已经导入过，没有重复建任务",
            variant: "info",
            action: {
              label: DUPLICATE_TASK_ACTION,
              onClick: () => {
                void navigate(taskPath(result.id));
              },
            },
          });
          onCreated(result.id, "duplicate");
          onOpenChange(false);
          return;
        }
        toast.success(`已导入 ${result.segments} 句，正在加工`);
        setUrl("");
        setTitle("");
        setText("");
        onCreated(result.id);
        onOpenChange(false);
      },
      // 400 的 detail（含那句很长的「没找到时间戳…」）原样显示在表单里，
      // 它是唯一告诉用户「该复制哪一栏」的地方，不能被压成一句「导入失败」。
      onError: (caught) => setError(describeError(caught)),
    },
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="粘贴字幕导入"
      description="已经有文字记录时用这条路：导入后照常生成语义分段和 AI 笔记。"
      footer={
        <div className={styles.actions}>
          <button type="button" className={styles.linkButton} onClick={onOpenExtension}>
            <PuzzleIcon size={16} />
            用浏览器扩展可以直接从视频页导入
          </button>
          <div className={styles.actionsEnd}>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
            <Button variant="primary" {...submit.buttonProps} loadingLabel="正在导入…">
              导入并加工
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.stack}>
        {/* 三栏都接 onSubmit：单行栏按 Enter 直接提交，多行栏由 useEnterSubmit
            改成「裸 Enter 换行、Cmd/Ctrl+Enter 提交」——粘完字幕最自然的收尾动作
            是按回车，而不是把手移回鼠标去够右下角那颗按钮。输入法组字期间的
            Enter 由 useEnterSubmit 挡掉，不会把半句话提交出去。 */}
        <Field
          label="原视频链接"
          type="url"
          value={url}
          onChange={setUrl}
          placeholder="https://www.youtube.com/watch?v=…"
          hint="填了就能防止同一个视频被导入两次；不填也可以导入。"
          onSubmit={() => void submit.run()}
        />
        <Field
          label="标题"
          value={title}
          onChange={setTitle}
          placeholder="留空会用「导入的字幕」"
          onSubmit={() => void submit.run()}
        />
        <Field
          label="字幕文字记录"
          className={styles.subtitleArea}
          multiline
          rows={8}
          required
          value={text}
          onChange={setText}
          placeholder={PLACEHOLDER}
          hint="也可以直接粘贴 SRT / VTT 文件的内容。按 Cmd/Ctrl + Enter 直接导入。"
          onSubmit={() => void submit.run()}
        />

        <p
          className={cx(styles.parseHint, parse.segments.length > 0 && styles.parseHintOk)}
          role="status"
          aria-live="polite"
        >
          {subtitleHint(parse)}
        </p>

        {error ? (
          <p className={cx(styles.status, styles.statusError)} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
