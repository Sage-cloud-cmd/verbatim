# DeepTutor MCP result patch

Verbatim 的原文、笔记仍以 MCP 可读文本返回。DeepTutor 1.6.12 原适配器丢弃 `isError`、`structuredContent` 和初始化说明；本补丁将失败映射为 `ToolResult.success=false`，保留完整结构化结果到 metadata，并把分页、版本、来源和截短标记附加到模型可见文本，避免重复复制原文与笔记。初始化说明作为工具使用提示，不覆盖用户和平台指令。

`MCPConnectionManager.call_tool` 继续返回字符串，新增 `call_tool_result` 供 adapter 使用；连接恢复、超时、进度与取消路径保留。普通异常只回传异常类型，不回传内部错误细节。

## 安装

将 `mcp-results.py`、`test_mcp_results.py` 复制到服务器 `/opt/deeptutor/patches/`。在已有 `apply-patches.sh` 的 Responses 补丁之后、`exec "$@"` 之前添加：

```sh
python /opt/deeptutor-patches/mcp-results.py
```

该目录已通过容器卷挂载。脚本启动时检查已知源码位置，全部匹配后一次写入；重复运行不改文件。上游变更导致匹配失败时打印 WARNING 并保留原文件，不应用一半补丁。升级镜像后检查容器日志里的 `[local-patch]`。

## 验证

```sh
sudo docker exec -i deeptutor python - < /opt/deeptutor/patches/test_mcp_results.py
```

候选文件验证可给容器设置 `DT_MCP_MANAGER_PATH=/tmp/manager-candidate.py`，不修改运行中的源码。测试只用内存会话，不读取 MCP 配置、令牌、生产视频或服务商 Key。

## 回滚

安装前保留原始 manager 源码和 apply-patches.sh。移除启动脚本中的本补丁调用，将原始 manager 复制回 `/app/deeptutor/services/mcp/manager.py`，然后重启容器；保留原有 Tavily 和 Responses 补丁。也可以重建容器恢复镜像原文件。

2026-10-03 生产环境的备份在 `/opt/deeptutor/patches/rollback-learning-mcp-20261003/`，恢复本轮 DeepTutor 补丁的命令：

```sh
sudo cp /opt/deeptutor/patches/rollback-learning-mcp-20261003/apply-patches.sh /opt/deeptutor/patches/apply-patches.sh
sudo docker cp /opt/deeptutor/patches/rollback-learning-mcp-20261003/manager.original.py deeptutor:/app/deeptutor/services/mcp/manager.py
sudo docker restart deeptutor
```

Verbatim 对应完整 release 为 `/opt/verbatim/releases/e6f4313-mcp-learning-20261003`；旧的 `/opt/verbatim/releases/e6f4313-mcp-cursor-20261003` 已保留，回退时原子切换 `/opt/verbatim/current` 到旧 release，再重启 `verbatim-api` 和 `verbatim-worker`。源码分支尚未合并，常规发布前必须纳入本轮修改。
