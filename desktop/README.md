# Windows 独立桌面端打包说明（Electron）

在 Windows 电脑上执行以下命令，即可基于 `app/dist` 打包出独立 `.exe` 安装包与便携版（无需浏览器）：

```powershell
cd desktop
npm install
npm run dist:win
```

输出文件位于 `desktop/release/`。
