// 构建环境兼容补丁：某些容器 / 受限文件系统会拦截 copy_file_range，
// 导致 Node 的 fs.copyFileSync 抛 EPERM（Vite 复制 public/、electron-builder 打包都会触发）。
// 这里在 EPERM 时回退到 readFileSync + writeFileSync，不改变业务源码，也不影响产物。
'use strict';
const fs = require('fs');

if (!fs.__lumenCopyFileFallback) {
  fs.__lumenCopyFileFallback = true;

  const isCopyErr = (err) => err && (err.code === 'EPERM' || err.code === 'ENOSYS' || err.code === 'EOPNOTSUPP');

  const sync = fs.copyFileSync;
  fs.copyFileSync = function copyFileSyncFallback(src, dest, flags) {
    try {
      return sync.call(this, src, dest, flags);
    } catch (err) {
      if (isCopyErr(err)) {
        fs.writeFileSync(dest, fs.readFileSync(src));
        return undefined;
      }
      throw err;
    }
  };

  // 回调式 fs.copyFile：graceful-fs / fs-extra.copy 走这条路径（electron-builder 打包 node_modules 用）
  // 本补丁经 NODE_OPTIONS --require 最先加载，graceful-fs 会缓存这个替换后的版本。
  if (typeof fs.copyFile === 'function') {
    const cbCopy = fs.copyFile;
    fs.copyFile = function copyFileFallback(src, dest, flagsOrCb, maybeCb) {
      const cb = typeof flagsOrCb === 'function' ? flagsOrCb : maybeCb;
      const flags = typeof flagsOrCb === 'function' ? undefined : flagsOrCb;
      cbCopy.call(this, src, dest, flags, function (err) {
        if (isCopyErr(err)) {
          try {
            fs.writeFileSync(dest, fs.readFileSync(src));
            if (cb) cb(null);
          } catch (e2) {
            if (cb) cb(e2);
          }
          return;
        }
        if (cb) cb(err);
      });
    };
  }

  if (fs.promises && fs.promises.copyFile) {
    const asyncCopy = fs.promises.copyFile;
    fs.promises.copyFile = async function copyFileFallbackAsync(src, dest, flags) {
      try {
        return await asyncCopy.call(this, src, dest, flags);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'ENOSYS' || err.code === 'EOPNOTSUPP')) {
          await fs.promises.writeFile(dest, await fs.promises.readFile(src));
          return undefined;
        }
        throw err;
      }
    };
  }
}
