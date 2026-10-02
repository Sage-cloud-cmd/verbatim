// Run once by the owner on their own computer: makes the age key pair for off-site backups.
//   bun deploy/backup-key.ts ~/verbatim-backup-key.txt
// The private key is written to that file (mode 0600, never overwritten) in age-keygen's format, so
// the official `age -d -i` can read it too. Only the public key (`age1…`) goes to the server.
import { closeSync, openSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { generateX25519Identity, identityToRecipient } from "age-encryption";

const arg = process.argv[2];
if (!arg || arg.startsWith("-")) {
  console.error("用法：bun deploy/backup-key.ts <保存私钥的文件>，例如 ~/verbatim-backup-key.txt");
  process.exit(2);
}
const path = resolve(arg);

const identity = await generateX25519Identity();
const recipient = await identityToRecipient(identity);

let fd: number;
try {
  fd = openSync(path, "wx", 0o600);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(
    code === "EEXIST"
      ? `${path} 已经存在，不会覆盖。如果它是之前生成的备份私钥，请继续用它；要换新的，请换一个文件名。`
      : `写不了 ${path}（${code ?? "未知错误"}）`,
  );
  process.exit(1);
}
try {
  writeSync(
    fd,
    `# created: ${new Date().toISOString()}\n# public key: ${recipient}\n${identity}\n`,
  );
} finally {
  closeSync(fd);
}

console.log(`已生成备份私钥：${path}（只有你自己能读）

公钥，运行 bash deploy/backup-setup.sh 时填它（公钥可以公开）：

  ${recipient}

现在就做：
  1. 把私钥文件存进密码管理器（作为附件或安全笔记），或者打印出来放在安全的地方。
  2. 没有这把私钥，谁也打不开异地备份，包括你自己；丢了只能重新生成，之前的备份全部作废。
  3. 不要把私钥放到服务器上，也不要发给任何人。服务器只需要上面的公钥。
  4. 存好以后，可以把这个文件从电脑上删掉；演练恢复时再从密码管理器取出来。`);
