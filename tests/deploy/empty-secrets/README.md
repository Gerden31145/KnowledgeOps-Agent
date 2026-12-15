此目录仅用于 CD01 隔离练习的只读挂载，不含 GitHub 私钥。
练习不请求真实 GitHub，也不应在这里放入真实密钥。
`sentry-auth-token` 是本地无 Sentry 构建使用的零字节占位文件；真实上传 Token 只能由 CI 写入被 Git／Docker context 排除的 `.secrets/` 临时文件。
