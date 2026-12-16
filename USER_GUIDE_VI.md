# Hướng dẫn sử dụng

Anime Slideshow Factory tạo slideshow từ ảnh tĩnh, lời thoại và phụ đề. Video được ghép bằng FFmpeg. Ứng dụng không tạo chuyển động bằng AI.

## Màn hình chính

Thanh bên chỉ còn ba mục: Dự án, Tạo video, Cài đặt.

- **Tạo video** là nơi dán kịch bản tiếng Nhật, dùng người kể đã lưu, bật phụ đề Cinematic Bold và bấm Tạo video.
- **Cài đặt** chia tab: Công cụ, Tài khoản AI, Người kể, Nhật ký.
- Phụ đề Nhật mặc định bật: chữ trắng đậm, nhấn vàng, viền đen, mép dưới an toàn. Thời gian lấy từ audio thật.

Các màn kỹ thuật cũ vẫn còn trong mã nguồn nhưng không hiện trên thanh bên.

## Demo

Demo gồm 1 project, 1 tập, 1 chương, 3 cảnh, 3 ảnh PNG, 3 WAV, 3 phụ đề và một job render tập. Ảnh là hình màu đặc. WAV là tiếng đơn 1,2 giây, 22050 Hz. Cả hai được tạo trong máy. Demo không gọi OpenAI và không gọi VOICEVOX.

Nhân vật Aoi dùng một ID trên cả ba cảnh, trang phục `áo thủy thủ`, tóc `đen`. Ba câu tiếng Nhật là `雨が降る。`, `葵は傘を差す。` và `夜の街を歩く。`

Nếu project demo đã có, bấm lại không tạo project thứ hai.

Video thử đã render trên bản cài nằm ở `release\demo-episode.mp4`. FFprobe đọc được H.264, AAC, 1920x1080, 30 FPS, dài 2,6 giây.

## Kiểm tra hệ thống

Đọc cột chi tiết, không chỉ nhìn Đạt. Một số mục cố ý không đạt khi máy chưa cấu hình:

- OpenAI không đạt khi chưa lưu API key.
- Muse không đạt khi chưa có phiên được kiểm tra.
- VOICEVOX không đạt khi engine `127.0.0.1:50021` không mở.
- Fallback đạt khi thứ tự đúng là OpenAI rồi Muse và Muse không được gọi tạo ảnh. Mục này không chứng minh một lần gọi Muse thật.
- Ảnh mẫu chỉ kiểm tra cách nhận PNG. Mục này không tải ảnh từ internet.
- Electron chỉ đạt khi đang chạy cửa sổ ứng dụng. Trong bộ test Node, mục này không đạt.

Cách lưu key, đăng nhập Muse, cài FFmpeg và VOICEVOX nằm trong `INSTALL_WINDOWS.md`.

## Thư mục một cảnh

Dữ liệu nằm trong `%APPDATA%\Anime Slideshow Factory`. Một cảnh đủ nội dung có dạng:

```text
library\<projectId>\EP01\CH01\SC001\
  scene.json
  image.png
  image_metadata.json
  narration_ja.txt
  voice.wav
  subtitle_ja.srt
  subtitle_ja.ass
  scene.mp4
```

`scene.json` lưu ID tài nguyên trong database. Ảnh đã khóa không bị job tự động ghi đè. Nhạc nền và hiệu ứng là tùy chọn.

## Render

Màn Render dùng các trạng thái Waiting, Processing, Completed, Failed và Cancelled. Màn này hiện tiến độ, thời gian, cảnh hiện tại, lỗi FFmpeg và đường dẫn file.

Có thể render một cảnh, một chương, cả tập, hoặc ghép các chương đã có video. Cảnh thiếu ảnh hoặc thiếu WAV dừng với lỗi và không tạo MP4. Cảnh đã đạt FFprobe được giữ. Render lại chỉ làm cảnh chưa đạt. Ghép chương không tự render cảnh còn thiếu.

Trộn âm có narration, nhạc nền, hiệu ứng, fade và transition. Ảnh tĩnh có pan và zoom. Phụ đề ASS được burn-in. Âm được chuẩn hóa loudness. Fade và chuyển cảnh chỉ được thêm khi clip dài hơn mức tối thiểu.

## Việc cần biết

- Narration tiếng Nhật được giữ riêng, không tự dịch.
- Thời lượng phụ đề lấy từ WAV, không lấy từ số ký tự.
- Hạn mức ngân sách bằng 0 thì job tạo ảnh chờ, không được báo là đã tạo.
- Log lỗi xem ở màn Logs hoặc file `logs\app.log`.
