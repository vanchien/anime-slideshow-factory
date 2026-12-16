# BUILD_REPORT

Ngày build: 2026-11-08. Máy Windows 10.0.26200, Node v24, npm 11.

## Kết quả

File cài đã được tạo và đã cài chạy được:

- `release/Anime Slideshow Factory Setup 0.1.0.exe` — 122.129.304 byte
- `release/win-unpacked/Anime Slideshow Factory.exe` — bản không đóng gói, 249.832.448 byte
- `release/demo-episode.mp4` — 135.244 byte, video thử từ bản đã cài

Bản cài không được ký số. electron-builder báo không có chứng chỉ và bỏ qua bước ký.

## Công cụ

- electron 45.2.3
- electron-vite 6.0.0
- electron-builder 26.18.0
- NSIS 3.0.4.1, cài theo thư mục, không phải one-click
- `signAndEditExecutable` tắt
- `deleteAppDataOnUninstall` tắt

Lệnh trong `package.json`:

```text
npm run dist
```

Lệnh này build Vite xong rồi gọi `electron-builder --win nsis --publish never`. Lần chạy `npm run dist` đầu tiên dừng với HTTP 504 khi tải Electron từ GitHub. Lần gọi electron-builder thứ hai cũng 504 ở file `7zip-win-x64.tar.gz`. File GitHub trả về chỉ là trang “504 Gateway Time-out”.

Bản EXE hiện có được tạo bằng lệnh sau, dùng Electron đã có trong `node_modules` và mirror cho bộ công cụ NSIS:

```text
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://mirrors.huaweicloud.com/electron-builder-binaries/'
npx electron-builder --win nsis --publish never --config.electronDist="C:\Users\Hello\Desktop\JPAuto\node_modules\electron\dist"
```

Cấu hình NSIS: `oneClick` false, `perMachine` false, `allowToChangeInstallationDirectory` true, `allowElevation` true, `deleteAppDataOnUninstall` false. Gói asar gồm `out`, `config` và `package.json`. `config/image_routing.json` có mặt trong `app.asar`.

## Cài và chạy

Installer được chạy im lặng vào thư mục tự chọn:

```text
C:\Users\Hello\AppData\Local\Temp\asf-install
```

Thư mục này nhận đúng `Anime Slideshow Factory.exe`. Ứng dụng được mở với:

- `ASF_USER_DATA=C:\Users\Hello\AppData\Local\Temp\asf-package-profile`
- `REMOTE_DEBUGGING_PORT=9224`

QA trong tiến trình Electron báo dữ liệu nằm ở profile tạm, ngoài thư mục chạy. Database là `asf-package-profile\asf.sqlite`. Hai bản sao lưu được ghi:

- `backups\asf-2026-11-08T10-03-29-427Z-f250be.sqlite` — 315.392 byte
- `backups\asf-2026-11-08T10-04-44-764Z-e6c020.sqlite` — 323.584 byte

Log thường: `logs\app.log`. Log có dòng sao lưu và, sau khi tiến trình bị `taskkill /F`, lần mở sau ghi cảnh báo “Phiên trước không đóng sạch”. `runtime.json` trước lần mở đó là `cleanShutdown: false`. `logs\crash.log` chưa xuất hiện vì không có exception chưa bắt.

Gỡ bản cài tạm xong, thư mục cài biến mất. Profile tạm và `asf.sqlite` vẫn còn. Khi không đặt `ASF_USER_DATA`, dữ liệu mặc định là `%APPDATA%\Anime Slideshow Factory`.
