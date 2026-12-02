# Rak Tonton

Katalog streaming anime statis yang dibangun dari data publik Samehadaku. Frontend-nya HTML/CSS/JS tanpa build step, datanya diambil oleh skrip Node yang memakai Chrome headless untuk melewati challenge Cloudflare di sisi sumber.

Situs live: https://aomixplorer.github.io/raktonton/

## Isi repo

```
docs/            situs statis yang disajikan GitHub Pages
docs/data/       hasil scrape (json)
src/             transport dan parser sumber
scripts/         build-data.js, pengisi folder docs/data
```

## Mengisi data

```sh
npm install
npx playwright install chromium   # atau pakai Chrome yang sudah terpasang
BROWSER_POOL=4 node scripts/build-data.js
```

Variabel yang berguna:

| Variabel | Efek |
| --- | --- |
| `BROWSER_POOL` | jumlah tab paralel (default 1) |
| `BUILD_CONCURRENCY` | jumlah pekerja bersamaan |
| `LATEST_PAGES` | berapa halaman feed terbaru diambil (default 3) |
| `SKIP_DETAIL=1` | lewati detail seri |
| `SKIP_WATCH=1` | lewati data pemutar |
| `WATCH_BACKFILL=1` | ambil pemutar untuk semua episode di semua seri |

Skrip hanya mengunduh yang belum ada, jadi aman dijalankan berulang untuk pembaruan.

## Pembaruan otomatis

File `refresh-workflow.yml` di root repo adalah workflow GitHub Actions yang menjalankan scrape tiap 4 jam. Salin isinya ke `.github/workflows/refresh.yml` lewat web GitHub (Add file > Create new file) supaya aktif. Token yang dipakai sekarang belum punya izin `workflow`, jadi file itu belum bisa dipasang lewat API.

## Catatan

Video tidak disimpan di repo ini. Halaman tonton memuat iframe dari server penyedia aslinya. Metadata dan embed milik Samehadaku.
