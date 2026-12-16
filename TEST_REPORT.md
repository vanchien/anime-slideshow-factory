# TEST_REPORT

Ngày chạy: 2026-11-08.

## Tự động

`npm run typecheck` đạt.

`npm test`: 11 file, 58 test, tất cả đạt, khoảng 2,43 giây. Bộ cũ còn 54 test. Bốn test mới nằm trong `tests/production.test.ts` và `tests/production.live.test.ts`:

- Sao lưu SQLite, file mở đầu bằng `SQLite format 3`, chỉ giữ 8 bản mới nhất.
- QA báo thiếu Electron, OpenAI key, Muse và dữ liệu demo khi chạy trong Vitest. Fallback, ngân sách, kiểm tra byte ảnh và FFmpeg giả lập đạt.
- Demo tạo đúng một project, ba ảnh, ba WAV, ba ASS và một `episode.mp4` có chữ `ftyp`. Gọi lần hai không tạo project mới.
- Job `status = running` được mở lại thành `queued` với `error_code = worker_stopped`.
- FFmpeg thật trên máy encode một clip và FFprobe chấp nhận H.264, AAC, 1920x1080, 30 FPS.

## Bản đã cài

Bản trong `C:\Users\Hello\AppData\Local\Temp\asf-install` được điều khiển qua cổng 9224. Demo tạo:

- 1 project `Demo slideshow`, id `prj_73034509-0710-4977-9dd0-83ad4f7b5985`
- 1 tập `EP01`, 1 chương `CH01`, 3 cảnh `SC001`–`SC003`
- 3 `image.png`, 3 `voice.wav`, 3 `subtitle_ja.srt`, 3 `subtitle_ja.ass`
- `chapter.mp4` và `episode.mp4`

Job `episode.render` kết thúc `succeeded`, trạng thái `Completed`, ba cảnh hoàn thành, không cảnh lỗi. Thời gian job khoảng 2,4 giây.

FFprobe trên `episode.mp4`:

- video `h264`, 1920x1080, `avg_frame_rate` `30/1`
- audio `aac`
- thời lượng `2.600000` giây
- định dạng `mov,mp4,m4a,3gp,3g2,mj2`

File này được chép thành `release/demo-episode.mp4`. Ảnh PNG và WAV là mẫu tạo trong máy, không phải ảnh OpenAI và không phải giọng VOICEVOX. Phụ đề ASS của cảnh đầu có `雨が降る。`, font `Noto Sans CJK JP`, màu `&H00FFFFFF`, viền đen, `Alignment` 2, `MarginV` 42. Metadata ảnh có cùng `characterId`, trang phục `áo thủy thủ` và tóc `đen`.

## Mười bốn hạng mục trên bản đã cài

| Hạng mục | Kết quả | Điều đã đo |
| --- | --- | --- |
| Electron startup | Đạt | Electron 45.2.3, dữ liệu ở profile tạm |
| SQLite database | Đạt | `asf.sqlite` đọc được, 1 project, có `app.log` |
| OpenAI API connection | Không đạt | Chưa có API key. Không có yêu cầu mạng |
| Muse AI login | Không đạt | `login_required`. Chưa cấu hình tín hiệu UI |
| Provider fallback | Đạt | Thứ tự `openai -> muse`. Muse không được dùng để tạo ảnh vì `imageGenerationSupported` là false. Đây là kiểm tra cấu hình, không phải một lần chuyển nhà cung cấp thật |
| Budget tracking | Đạt | Sổ cái 0 dòng. Hạn mức đang là 0 |
| Image download | Đạt | PNG mẫu được nhận, byte rác bị từ chối. Không tải ảnh từ mạng |
| Character consistency metadata | Đạt | Một nhân vật giữ trang phục và tóc trên 3 cảnh |
| VOICEVOX | Không đạt | `Không kết nối được VOICEVOX.` Engine tại `127.0.0.1:50021` không chạy |
| Japanese subtitle | Đạt | Ba file ASS có câu tiếng Nhật và định dạng đã chốt |
| Scene linking | Đạt | `scene.json` của ba cảnh khớp ID ảnh trong `scene_assets` |
| FFmpeg render | Đạt | Clip kiểm tra riêng đạt H.264, AAC, 1920x1080, 30 FPS, dài 1,00 giây. Video tập cũng được FFprobe đọc |
| Job queue recovery | Đạt | Lần mở đầu có 0 job đang chạy. Test riêng chứng minh một job `running` được đưa lại hàng đợi |
| Application restart recovery | Đạt | Database nằm ngoài thư mục chạy. Sau `taskkill /F`, lần mở sau ghi log phiên trước không đóng sạch |

## Chưa chứng minh

Chưa có kết nối OpenAI thành công, chưa có phiên Muse Logged In, và chưa có WAV do VOICEVOX tạo. Những mục này bị tính không đạt. Không có speaker, API key hay file âm thanh nào được bịa.
