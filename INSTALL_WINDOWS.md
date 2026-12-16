# Cài Anime Slideshow Factory trên Windows

Ứng dụng chạy trên Windows 10 và Windows 11. File cài là:

```text
release\Anime Slideshow Factory Setup 0.1.0.exe
```

## Cài đặt

1. Mở file EXE ở trên.
2. Chọn cài cho người dùng hiện tại hoặc cho mọi người dùng.
3. Ở bước thư mục, chọn nơi cài. Installer không phải dạng một cú bấm, nên thư mục có thể đổi.
4. Cài xong, mở **Anime Slideshow Factory** từ shortcut hoặc từ thư mục đã chọn.

Bản đã được thử bằng cài im lặng vào `C:\Users\Hello\AppData\Local\Temp\asf-install`. File chương trình xuất hiện đúng trong thư mục đó.

## Dữ liệu không nằm trong thư mục cài

Project, database, ảnh, âm thanh, video và log nằm ở:

```text
%APPDATA%\Anime Slideshow Factory
```

Database là `asf.sqlite`. Cài đè hoặc gỡ ứng dụng không được cấu hình để xóa thư mục này. `deleteAppDataOnUninstall` đang tắt. Gỡ bản cài thử đã xóa thư mục chương trình và giữ nguyên thư mục dữ liệu.

Muốn chạy một bản thử tách khỏi dữ liệu thật, đặt biến môi trường `ASF_USER_DATA` thành một đường dẫn tuyệt đối trước khi mở EXE.

## Sao lưu và log

Mỗi lần mở, ứng dụng ghi một bản sao `asf-*.sqlite` vào:

```text
%APPDATA%\Anime Slideshow Factory\backups
```

Chỉ 8 bản mới nhất được giữ. Nút **Sao lưu database** trên Dashboard tạo thêm một bản. Lỗi sao lưu được ghi log và không chặn việc mở ứng dụng.

Log thường:

```text
%APPDATA%\Anime Slideshow Factory\logs\app.log
```

Nếu tiến trình gặp exception chưa bắt hoặc promise bị từ chối mà không có người xử lý, dòng lỗi được thêm vào:

```text
%APPDATA%\Anime Slideshow Factory\logs\crash.log
```

File này chỉ xuất hiện sau một lỗi kiểu đó. Lần chạy thử không tạo `crash.log`.

`runtime.json` trong thư mục dữ liệu ghi phiên có đóng sạch hay không. Nếu lần trước bị tắt giữa chừng, lần mở sau đưa job đang chạy về hàng đợi và ghi cảnh báo trong `app.log`.

## FFmpeg

Render cần `ffmpeg.exe` và `ffprobe.exe` trên PATH hoặc được ứng dụng tìm thấy. Máy thử đã có FFmpeg 9.0.2 từ WinGet. Cài bằng:

```text
winget install Gyan.FFmpeg
```

Đóng ứng dụng, mở lại, rồi vào Settings và bấm dò công cụ nếu đường dẫn còn trống. Video xuất ra MP4, H.264, AAC, 1920x1080, 30 FPS. Ứng dụng không tự tải FFmpeg.

## VOICEVOX

Giọng tiếng Nhật dùng VOICEVOX chạy tại máy, đúng địa chỉ:

```text
http://127.0.0.1:50021
```

1. Cài VOICEVOX cho Windows từ trang phát hành chính thức của VOICEVOX.
2. Mở VOICEVOX và bật engine. Cổng mặc định là 50021.
3. Trong ứng dụng, mở màn Voice và bấm kiểm tra kết nối.
4. Chỉ chọn speaker có trong danh sách VOICEVOX trả về.

Lần kiểm tra này engine không chạy, nên mục VOICEVOX không đạt với thông báo `Không kết nối được VOICEVOX.` Ứng dụng không tạo WAV giả khi engine tắt.

## OpenAI API key

Đăng nhập trang ChatGPT không phải API key. Key có dạng dùng cho API và được lưu vào Credential Manager của Windows. Nếu nơi đó không dùng được, ứng dụng giữ bản mã hóa bằng DPAPI trong thư mục dữ liệu.

1. Mở màn hình nhà cung cấp.
2. Dán API key vào ô OpenAI và lưu.
3. Bấm kiểm tra kết nối. Ứng dụng chỉ báo thành công khi API trả lời.
4. Đặt hạn mức tháng trước khi tạo ảnh. Hạn mức 0 giữ job tạo ảnh trong hàng đợi.
5. Model ảnh và chất lượng đang dùng mức high đã cấu hình. Không có key nào được ghi sẵn trong mã.

Khi chưa có key, kiểm tra hệ thống báo không đạt và không gửi yêu cầu mạng.

## Muse AI

1. Mở màn hình nhà cung cấp.
2. Điền tín hiệu chữ trên trang khi đã đăng nhập và khi chưa đăng nhập.
3. Bấm **Mở trang đăng nhập Muse**. Cửa sổ thuộc ứng dụng, profile là `persist:asf-muse`.
4. Đăng nhập bằng tay trên cửa sổ đó. Ứng dụng không lấy cookie, không vượt CAPTCHA.
5. Bấm kiểm tra. Trạng thái chỉ là Logged In sau một lần kiểm tra thấy tín hiệu đã cấu hình.

Nếu chưa kiểm tra, trạng thái là Login Required hoặc Session Expired. Bản hiện tại có `imageGenerationSupported` là false, nên Muse không được gọi để tạo ảnh và một job ảnh không được báo thành công chỉ vì Muse đăng nhập.

Thứ tự ảnh là OpenAI trước, Muse sau. Muse chỉ được xét khi đã đăng nhập, cấu hình cho biết Muse tạo ảnh được, và còn hạn mức.
