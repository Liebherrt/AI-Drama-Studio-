AI DRAMA STUDIO — PAKET DEPLOY WORKER V15

Isi:
- src/index.js: Worker V15 yang sebelumnya diunggah.
- wrangler.toml: nama Worker ai-drama-api.
- .github/workflows/deploy-worker.yml: workflow deployment manual.

PENTING:
1. Workflow sengaja hanya memakai workflow_dispatch (manual), bukan otomatis setiap commit.
2. Jangan jalankan workflow sebelum memastikan nama Worker di Cloudflare memang ai-drama-api
   dan token Cloudflare memiliki izin Edit untuk Worker tersebut.
3. Worker harus tetap memiliki secrets GEMINI_API_KEY dan MAGIC_HOUR_API_KEY.
   Jangan masukkan nilai secret ke file atau chat.
4. Deployment Worker V15 hanya memperbarui backend API. Ini TIDAK otomatis membuat
   film 12–15 menit, tidak menghasilkan lima adegan animasi, dan tidak mengekspor MP4 final.
5. Source Worker telah lolos pemeriksaan sintaks JavaScript (node --check).
6. Paket ini belum di-deploy ke Cloudflare.

Cara memasang:
- Ekstrak isi ZIP ke root repositori GitHub Liebherrt/AI-Drama-Studio-.
- Pastikan struktur src/index.js, wrangler.toml, dan .github/workflows/deploy-worker.yml
  tetap sama.
- Commit file-file tersebut ke branch main.
- Buka tab Actions, pilih "Deploy AI Drama Studio Worker", lalu Run workflow.
- Periksa hasil run sebelum menganggap deployment berhasil.
