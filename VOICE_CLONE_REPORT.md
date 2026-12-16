# Voice Cloning Studio

Ngày kiểm tra: 2026-11-08. Báo cáo này chỉ ghi những gì đã chạy được trên máy.

## Model

| Engine | Vai trò | Trạng thái trên máy này |
| --- | --- | --- |
| OpenVoice V2 | Clone giọng local, engine chính | Chưa dùng được. Python không có `openvoice`, `melo` hay `torch`. Chưa chọn checkpoint. Ứng dụng không tự tải model |
| VOICEVOX | TTS tiếng Nhật dự phòng | Không chạy. `http://127.0.0.1:50021` từ chối kết nối |
| XTTS-v2 | Tùy chọn, chỉ khi giấy phép phù hợp | Bị khóa. Không tải weight và không có nút bật |

GPU có thật: NVIDIA GeForce RTX 4060 Ti, 16380 MB VRAM. Cửa sổ Voice Cloning đọc đúng thông tin này và đặt giới hạn 8192 MB. Chế độ auto chọn CUDA vì GPU có mặt. Khi không có GPU, phần cứng chuyển sang CPU. Chỉ một lượt tạo WAV được chạy mỗi lần để không nạp nhiều model cùng lúc.

## Giấy phép

- OpenVoice (mã nguồn MyShell) dùng MIT. Bản chạy local trong `scripts/openvoice_v2.py` không gửi audio và đặt `HF_HUB_OFFLINE` trước khi import. Checkpoint và MeloTTS do người dùng cài sẵn trên đĩa.
- VOICEVOX là engine TTS local, không phải bộ clone mẫu giọng. WAV của VOICEVOX được đánh dấu `cloned: false`.
- XTTS-v2 dùng Coqui Public Model License, không phải giấy phép tự do cho mọi mục đích. Engine bị chặn trong code và trên giao diện.

Profile chỉ được tạo khi người dùng chọn “tôi sở hữu” hoặc “được cấp phép”, ghi nguồn giấy phép, và tick xác nhận. Không có thư viện giọng diễn viên hay người nổi tiếng. Không có đường upload audio.

## Cài OpenVoice V2

1. Cài Python 3.10 hoặc 3.11 và FFmpeg.
2. Cài PyTorch bản CUDA theo hướng dẫn hiện tại của PyTorch cho Windows.
3. Cài gói `openvoice` và `melo` vào đúng Python mà Settings đang trỏ tới.
4. Tải checkpoint OpenVoice V2 từ phát hành chính thức và giải nén. Thư mục cần có `converter/config.json`, `converter/checkpoint.pth` và `base_speakers/ses/jp.pth`.
5. Trong Voice Cloning, dán đường dẫn checkpoint, để VRAM ở 8192 MB, rồi bấm Lưu cấu hình.
6. Mở VOICEVOX và bật engine cổng 50021 nếu muốn dùng fallback TTS.

MP3 và FLAC cần FFmpeg để chuyển thành WAV mono 16-bit. Lọc nhiễu dùng `afftdn`, cắt khoảng lặng dùng `silenceremove`, chuẩn hóa âm lượng dùng `loudnorm`. File gốc được giữ. Đây là bộ lọc FFmpeg, không phải model tách nhiễu.

Profile mẫu `JP-F-NARRATOR-001` (`voc_jp_f_narrator_001`) được tạo sẵn, chưa có mẫu giọng, chưa xác nhận quyền và không được dùng để tạo audio. Ứng dụng không gán profile này cho nhân vật.

## Kết quả kiểm thử

`npm run typecheck` đạt. `npm test`: 12 file, 63 test, tất cả đạt. Trong đó có lần chạy thật:

- Demo 3 cảnh được render bằng FFmpeg trên máy. `episode.mp4` tồn tại và qua `videoMeetsSpec` (H.264, 1920x1080, khoảng 30 fps, AAC, thời lượng lớn hơn 0).
- OpenVoice không ở trạng thái ready. XTTS vẫn blocked. Tạo một câu tiếng Nhật với profile đã xác nhận quyền nhưng thiếu model kết thúc thất bại, `wav_path` vẫn null. Không có WAV nào bị đánh dấu clone.
- Hai lần đọc bàn studio liên tiếp trả cùng tên GPU. Kết quả dò phần cứng và engine được giữ 30 giây, rồi bị xóa khi lưu cấu hình.

Bốn test studio trước đó vẫn đạt, và đường nối cảnh được kiểm thêm:

1. Nhập WAV, từ chối profile chưa xác nhận quyền, lưu hash SHA-256 khi đã xác nhận.
2. Tạo hai đoạn tiếng Nhật gắn `scene_id`, từ chối cảm xúc whisper vì engine không hỗ trợ, retry một đoạn, ghép WAV. Phụ đề của cảnh lấy mốc thời gian từ thời lượng WAV đo được của từng đoạn. `voice.wav` và `subtitle_ja.srt` được ghi vào thư mục cảnh. Đoạn đã bấm giữ thì không tạo lại. Giấy phép hết hạn thì lần tạo sau bị chặn. Profile `JP-F-NARRATOR-001` bị từ chối. Chuẩn hóa âm lượng không xóa file gốc.
3. Hai đoạn lệch mức âm bị QC đánh không đạt. Profile và gán nhân vật còn sau khi mở lại database.
4. VOICEVOX tắt thì không bịa speaker. Khi stub có speaker, WAV được tạo với `cloned: false`. Thiếu CUDA thì lệnh CUDA bị từ chối và chọn CPU. Lỗi checkpoint không tạo WAV và đoạn ở trạng thái failed.

WAV trong test tự động là tiếng đơn do test double ghi ra, không phải giọng OpenVoice. Metadata ghi `modelVersion: test-double` và `cloned: false`.

Cửa sổ dev đã mở màn Voice Cloning. Ba engine hiện đúng: OpenVoice unavailable, VOICEVOX unavailable, XTTS blocked. Không có file clone nào được tạo trong lần chạy này.

Kiểm tra phát âm và đối chiếu nội dung trả `unavailable`. So độ giống giọng không có điểm phần trăm vì chưa có model speaker verification.

## Giới hạn

- Chưa clone được một giọng thật trên máy này vì thiếu PyTorch, OpenVoice, MeloTTS và checkpoint.
- Cảm xúc anime, calm, emotional, serious, dramatic, excited, sad và whispering được liệt kê, nhưng cả OpenVoice V2 lẫn VOICEVOX đều không nhận các kiểu đó. Chọn kiểu khác `anime` bị từ chối. Pitch không được dùng để giả cảm xúc. Pitch chỉ mở với VOICEVOX.
- Chưa có nhận dạng giọng nói nên không phát hiện đọc sai chữ.
- Một lần tạo tối đa 24 đoạn hoặc 8000 ký tự, không tạo audio dài 150 phút trong một request.
- Profile nằm trong `%APPDATA%\Anime Slideshow Factory\voices` và bảng SQLite. Cập nhật ứng dụng không xóa thư mục này.
- File cài `release\Anime Slideshow Factory Setup 0.1.0.exe` được đóng trước module này và trước lần nối cảnh. Bản cài đó không chứa Voice Cloning. Lần chạy này không đóng gói lại.
- Giấy phép hết hạn hoặc bị thu hồi chặn lần tạo mới. Một profile chưa có bản ghi giấy phép chi tiết vẫn đi theo xác nhận quyền cũ, vì các test và profile đã lưu không có bảng giấy phép.
