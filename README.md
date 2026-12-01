# Weather Hub — Trung Tâm Theo Dõi Thời Tiết, Không Khí & Thiên Tai

[![CI / CD](https://github.com/Pyro9803/weather-hub/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/Pyro9803/weather-hub/actions/workflows/ci-cd.yml)

Ứng dụng web & bot theo dõi thời tiết, chất lượng không khí (AQI), lưu lượng sông và thiên tai (Việt Nam & quốc tế), chạy 100% trên **Cloudflare Workers Free**.

🌐 **Live:** https://weather-hub.nhatminhhoang08092003.workers.dev

## Kiến trúc Cloudflare Free
- **Workers + Workers Static Assets (`weather-hub`)**: Web Dashboard tương tác (bản đồ Leaflet, thẻ thời tiết theo thành phố, tìm & thêm bất kỳ thành phố nào trên thế giới qua Open-Meteo Geocoding, quản lý ngưỡng theo dõi) & REST API.
- **Cron Triggers (`*/30 * * * *`)**: Tự động kích hoạt quét dữ liệu mỗi 30 phút.
- **Cloudflare Workflows (`weather-hub-workflow`)**: Pipeline bền bỉ nhiều bước có retry tự động:
  1. Cập nhật thời tiết, US AQI, PM2.5 và lưu lượng sông (Flood API) từ **Open-Meteo** cho các địa điểm đang bật (Việt Nam & quốc tế).
  2. Quét bản tin thiên tai chính thức từ **NCHMF** (`nchmf.gov.vn/kttv/`), **GDACS** (Liên Hợp Quốc) và **USGS** (động đất).
  3. Khử trùng lặp và lưu vào **D1 (`weather-hub-db`)**.
  4. Tóm tắt ngắn gọn kèm khuyến nghị ứng phó bằng tiếng Việt qua **Workers AI** (`@cf/meta/llama-3.1-8b-instruct-fast`, fallback `@cf/google/gemma-4-26b-a4b-it`).
  5. Gửi thông báo qua **Telegram Bot** khi có sự kiện đạt ngưỡng cấu hình.

## Thiết lập Telegram Bot
1. Nhắn cho `@BotFather` trên Telegram → gõ `/newbot` để tạo bot và lấy `BOT_TOKEN`.
2. Nhắn `/start` cho bot mới tạo (hoặc dùng `@userinfobot`) để lấy `CHAT_ID` của bạn.
3. Gắn `TELEGRAM_BOT_TOKEN` làm secret cho Worker:
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN --name weather-hub
   ```
4. Mở Web Dashboard → bấm **⚙️ Telegram & AI** → nhập `Telegram Chat ID` → **Lưu cấu hình** → **📨 Gửi tin nhắn test**.
5. *(Tùy chọn)* Để chat trực tiếp với bot bằng lệnh `/thoitiet`, `/canhbao`, `/quet`, đăng ký webhook:
   ```bash
   curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://weather-hub.nhatminhhoang08092003.workers.dev/api/telegram/webhook"
   ```

## CI/CD với GitHub Actions
Workflow [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) chạy tự động trên mỗi PR và push vào `main`:
1. **CI (`ci`):** Chạy `npm ci`, `npm run typecheck`, `npx cf build`, và `npx cf deploy --prebuilt --dry-run`.
2. **CD (`deploy`):** Khi push lên `main` (hoặc chạy tay bằng *Run workflow*), tự động deploy bản build lên Cloudflare Workers và kiểm tra endpoint `/api/health`.

### Cấu hình Secret cho tự động Deploy
Trong GitHub repo → **Settings → Secrets and variables → Actions**:
- `CLOUDFLARE_ACCOUNT_ID` — đã được thiết lập sẵn.
- `CLOUDFLARE_API_TOKEN` — tạo API Token trong Cloudflare Dashboard với quyền:
  - **Account → Workers Scripts → Edit**
  - **Account → D1 → Edit**
  - **Account → Workflows → Edit**
  - **Account → Workers AI → Read**

Hoặc thiết lập nhanh bằng `gh` CLI:
```bash
gh secret set CLOUDFLARE_API_TOKEN --repo Pyro9803/weather-hub
```

## Phát triển cục bộ & Triển khai
```bash
npm install
npm run typecheck
npx cf dev       # Chạy local
npx cf deploy    # Triển khai lên Cloudflare (sau khi `npx cf auth login`)
```
