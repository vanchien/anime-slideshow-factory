# Anime Slideshow Factory

Bản Windows đầy đủ: tải zip trên GitHub Releases, giải nén vào cùng một thư mục, rồi mở `Chay.bat`.

Không cần cài Node.js, Python, FFmpeg, VOICEVOX hay GPT-SoVITS.

## Máy cần có

- Windows 10 hoặc Windows 11, 64-bit
- Card NVIDIA và driver NVIDIA, để tạo giọng nói trên GPU
- Khoảng 15 GB trống sau khi giải nén

## Cách chạy trên máy khác

1. Mở trang Releases của repo này.
2. Tải hết các file `AnimeSlideshowFactory-win-x64-partXX.zip`.
3. Giải nén tất cả zip vào **cùng một thư mục**.
4. Mở `Chay.bat` hoặc `Anime Slideshow Factory.exe`.

Giữ thư mục `runtime` nằm cạnh file exe. Không chỉ copy riêng file exe sang máy khác.

OpenAI và ElevenLabs là tùy chọn. Dán API key trong Cài đặt nếu muốn dùng các dịch vụ đó. Giọng nói cục bộ, slideshow, phụ đề và hiệu ứng âm thanh chạy bằng bộ đi kèm.

## Dữ liệu

Ứng dụng ghi dự án, giọng đã học và file xuất vào `%APPDATA%\Anime Slideshow Factory\`. API key không nằm trong bản tải về.

## Phát triển

Cần Node.js 22 trở lên.

```powershell
npm install
npm run dev
npm test
```

Bản đóng gói nằm ngoài repo, trong thư mục release của máy build. Repo chỉ chứa mã nguồn.
