# Menjalankan AI Drama Studio di Kaggle (gratis-first)

Notebook: [AI-Drama-Studio-Checkpoint.ipynb](./AI-Drama-Studio-Checkpoint.ipynb)

## Sekali saja
1. Buka [Kaggle Notebooks](https://www.kaggle.com/code).
2. Pilih **New Notebook → Import Notebook** lalu masukkan URL GitHub notebook:
   https://github.com/Liebherrt/AI-Drama-Studio-/blob/main/kaggle/AI-Drama-Studio-Checkpoint.ipynb
3. Pada **Settings → Accelerator**, pilih **GPU** jika kuota akun mengizinkan. Internet harus aktif agar dependensi dan model dapat diunduh.
4. Jalankan sel dari atas. Notebook mengambil folder Drive yang sudah dibagikan publik melalui tautan yang dikonfigurasi di dalam notebook.

## Checkpoint / melanjutkan
- Di akhir sesi pilih **Save Version → Save & Run All**.
- Pada sesi/notebook berikutnya, tambahkan output versi sebelumnya sebagai **Data Source**.
- Jalankan ulang notebook. File yang memiliki hash valid dilewati; tahap gagal saja yang dicoba kembali.
- Simpan versi output Kaggle yang berisi checkpoint. Notebook tidak mengirim checkpoint kembali ke Google Drive.

## Yang dikerjakan notebook ini
- Mengunduh dan menginventarisasi foto karakter serta audio dubbing.
- Menyimpan manifest proyek dan checksum.
- Membuat mesh OBJ awal dari foto karakter memakai TripoSR jika GPU aktif.
- Menyimpan hasil mesh sebagai output versi Kaggle agar dapat dipakai lagi.

## Batasan yang harus jelas
Ini belum menghasilkan film final. Mesh dari satu foto bukan karakter siap animasi. Rigging, koreksi mesh, animasi dialog, penataan adegan, render Blender, sinkronisasi seluruh dubbing, dan validasi MP4 masih merupakan tahap terpisah. Jangan menganggap film selesai sebelum MP4 final benar-benar dirender dan diperiksa. Kaggle GPU gratis tunduk pada kuota dan ketersediaan; tidak ada jaminan sesi selalu tersedia. Tidak ada Gemini API, MagicHour, atau layanan berbayar yang dipanggil oleh notebook ini.
