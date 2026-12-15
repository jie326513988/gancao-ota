# 甘草酸不酸的OTA · 多项目固件分发中心

基于 GitHub Pages 的多项目统一固件分发、版本管理与 Web Serial 网页烧录中心（仅存放编译产物 `.bin`、`manifest.json`、`projects.json` 与静态前端页面，不含工程源码）。

## 在线入口

- **多项目总览页**：<https://jie326513988.github.io/gancao-ota/>
- **ESP32 网页版高速烧录器（USB 直连）**：<https://jie326513988.github.io/gancao-ota/flasher/>
- **`jdi_096`（赛博挂坠 · ESP32-C3）**
  - 项目页：<https://jie326513988.github.io/gancao-ota/jdi_096/>
  - 清单：`https://jie326513988.github.io/gancao-ota/jdi_096/manifest.json`
  - 立创开源硬件：<https://oshwhub.com/jie326513988/cyber-pendant>
- **`mini_2812`（迷你幻彩点阵 16×16 · ESP32-S3）**
  - 项目页：<https://jie326513988.github.io/gancao-ota/mini_2812/>
  - 清单：`https://jie326513988.github.io/gancao-ota/mini_2812/manifest.json`
  - 立创开源硬件：<https://oshwhub.com/jie326513988/mi-ni-dian-zhen-ws2812>
- **`watch_nrf52832`（nRF52832 反射屏智能手表 · nRF52832）**
  - 项目页：<https://jie326513988.github.io/gancao-ota/watch_nrf52832/>
  - 蓝牙 OTA 控制台：<https://jie326513988.github.io/gancao-ota/watch_nrf52832/console/>
  - 清单：`https://jie326513988.github.io/gancao-ota/watch_nrf52832/manifest.json`

## 已接入项目对比

| 项目标识 (`slug`) | 硬件平台 | Flash 与分区摘要 | 无线 OTA / 烧录能力 |
| --- | --- | --- | --- |
| `jdi_096` | ESP32-C3（4MB Flash） | `nvs` `0x9000` / `otadata` `0xE000` / `app0` `0x10000` (1.8125MB) / `app1` `0x1E0000` / `storage` `0x3B0000` | Oura 配网控制台、方式 A/B OTA、自动回滚、Web USB 烧录 |
| `mini_2812` | ESP32-S3（16MB Flash） | `nvs` `0x9000` / `otadata` `0xE000` / `app0` `0x10000` (3MB) / `app1` `0x310000` / `storage` `0x610000` (LittleFS) | Oura 配网控制台、方式 A/B OTA、自动回滚、Web USB 烧录 |
| `watch_nrf52832` | nRF52832（512KB 片内 + 2MB GD25Q16） | 片内 `mcuboot` `0x0` (48KB) / `slot0` `0xC000` (448KB) / `storage` `0x7C000` (16KB)；外挂 `font_ext` `0x0` (1280KB) / `slot1` `0x140000` (444KB) / `kv` `0x1FB000` | Web Bluetooth 2M PHY 加密 OTA（MCUboot 外挂槽自动回滚）、BLE 外挂字库直刷、SWD J-Link 出厂底包 |

## 三种固件升级 / 烧录方式

1. **方式 A：设备直连云端升级（OTA）**  
   设备连网后进入自身配网网页「状态 → 无线固件升级」，点击检查更新并启动方式 A；设备通过 HTTPS 拉取对应 `<slug>/manifest.json` 与 `.bin`，校验后写入另一 OTA 槽位并带失败自动回滚保护。
2. **方式 B：手机 / 电脑浏览器中转或离线无线刷入（OTA）**  
   设备自身无外网时，可由浏览器拉取云端或本地已校验的 `.bin`，直接向设备热点 `http://192.168.4.1/` 发起无线刷写。
3. **方式 C：ESP32 网页版高速烧录器（USB Web Serial）**  
   无需安装 Python / ESP-IDF / 驱动命令行，使用桌面 Chrome / Edge 89+ 打开 [flasher/](https://jie326513988.github.io/gancao-ota/flasher/)：
   - **在线一键烧录**：直接选择 `jdi_096` 或 `mini_2812` 的任意历史版本，下载并完成 SHA-256 校验后写入 `0x10000`（默认同步重置 `0xE000 otadata`）；
   - **本地全能烧录**：支持拖入整包 `*_full.bin`（`0x0`）、纯应用（`0x10000`）、分区表（`0x8000`）或文件系统等多分段自定义地址；
   - **又快又稳**：自动识别 ESP USB-Serial/JTAG（跳过 Windows 切波特率重开端口）与 CH340/CP210x（`921600 → 460800 → 115200` 自动降档重试），默认开启 zlib 压缩传输与每段 ESP32 硬件 `SPI_FLASH_MD5` 校验，内置串口监视器。
   - **重要提示**：全新空白芯片或需要同步刷新 Bootloader / 分区表 / LittleFS 时，请使用各工程 `build_tool.py` 导出的整包 `*_full.bin`（`0x0`）在「本地 .bin 烧录」中烧写；线上 `manifest.json` 内 `.bin` 为纯应用镜像（`0x10000`）。

## 仓库目录结构与多项目接入规范

```text
gancao-ota/
├── .nojekyll
├── README.md
├── index.html                  # 多项目总览页（由各工程 tools/ota_pages/hub_index.html 同步）
├── projects.json               # 多项目汇总索引（publish 脚本自动合并保留其它项目）
├── flasher/                    # ESP32 网页版高速烧录器（自托管 esptool-js@0.7.1）
│   ├── index.html
│   ├── app.js
│   ├── flasher_core.js
│   └── vendor/
├── jdi_096/
│   ├── index.html
│   ├── manifest.json
│   └── firmware/*.bin
├── mini_2812/
│   ├── index.html
│   ├── manifest.json
│   └── firmware/*.bin
└── watch_nrf52832/
    ├── index.html
    ├── manifest.json
    ├── console/index.html      # Web Bluetooth OTA 与字库烧录控制台
    ├── resources/*.bin         # 外挂字库资源 (WFNT v1)
    └── firmware/*              # 签名 OTA 包 (*-signed.bin) 与 SWD 出厂底包 (*-full.hex)
```

新项目或新版本发布时，在对应工程根目录运行 `build_tool.py` 或执行：

```bash
python tools/ota_publish.py \
  --bin <app.bin> \
  --out-dir <gancao-ota> \
  --project-slug <slug> \
  --project-title "<标题>" \
  --project-desc "<简介>" \
  --template tools/ota_pages/index.html \
  --hub-template tools/ota_pages/hub_index.html
```

## 开源组件致谢

- 网页端串口烧录内核基于 Espressif 官方 [`esptool-js`](https://github.com/espressif/esptool-js) `v0.7.1`（Apache-2.0 License，完整许可证见 `flasher/vendor/LICENSE-esptool-js.txt`）。
