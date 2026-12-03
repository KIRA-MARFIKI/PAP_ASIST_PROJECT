# Desain Sistem PaP Asist

## Identitas Visual & Aset Merek
- Susunan identitas merek utama pada beranda, header hasil pencarian, dan halaman error menampilkan logo sayap Honda `public/honda.webp` tepat di atas logo judul `public/PAP1_nobackground.webp`.
- Favicon tab browser dan apple-touch-icon menggunakan `public/PAP_nonbackground.webp` (latar transparan agar tajam di tab browser terang maupun gelap).
- Watermark proteksi merek di seluruh antarmuka, modal, panel, kartu hasil, dan hasil tangkapan/unduhan menggunakan `public/Pap.webp`.

## Tema & Tipografi
- Tema terang berlatar putih bersih (`#FFFFFF`), teks utama `#18181B`, abu netral (`#F4F4F5`, `#E4E4E7`, `#71717A`).
- Satu warna aksen: merah Honda (`#CC0000`) untuk tombol aktif, badge notifikasi, tab terpilih, dan indikator fokus.
- Font: `Plus Jakarta Sans` dengan `font-variant-numeric: tabular-nums` untuk kode part, harga, jumlah stok, dan penghitung digit PIN.
- Radius: kolom pencarian bulat penuh (`9999px`), kartu dan tombol lain `8px`. Bayangan hanya pada dropdown dan panel melayang. Tanpa glow, glassmorphism, grid latar, atau emoji.

## Latar Gradien Sudut Merah Honda pada Beranda (`HomeRedGradientBackdrop`)
- Sesuai permintaan eksplisit pemilik proyek untuk identitas merek dealer Honda (R-01, R-31), layar beranda depan menampilkan dua lapisan gradien ambien merah Honda (`#CC0000` / `#E11D48` ke transparan) yang lembut khusus pada sudut **kanan atas** dan **kiri bawah**, sementara area tengah viewport dipertahankan putih bersih (`#FFFFFF`) agar logo, kolom pencarian, banner promo `1366 x 450`, dan 3 kartu kategori tetap mudah dibaca.
- Kelompok tombol ikon di pojok kanan atas pada beranda dibungkus permukaan putih netral (`bg-white/95`, border `#E4E4E7`) sehingga kontras ikon tetap memenuhi WCAG AA (`>= 4.5:1`) di atas gradien sudut kanan atas.
- Animasi looping GSAP (`> 5 detik`) pada lapisan gradien hanya menggunakan properti GPU (`x`, `y`, `scale`, `rotation`, `opacity`) untuk tujuan atmosfer merek halus (R-19), otomatis berhenti statis saat `prefers-reduced-motion: reduce`, serta menyediakan tombol jeda/jalankan yang dapat diakses di pojok kanan bawah (`44x44px`, ikon `Pause`/`Play`) untuk kepatuhan penuh WCAG & antislop R-39.

## Watermark Proteksi Merek (`Pap.webp`) & Atribusi Harga
- Penggunaan watermark `public/Pap.webp` pada hasil pencarian, hasil kategori, panel mengambang, modal, kartu hasil, preview kamera, Admin Asist, Upload Data Baru, Riwayat Upload, halaman error/404, serta pada setiap gambar hasil tangkapan kamera atau unduhan/ekspor adalah kebutuhan proteksi merek eksplisit dari pemilik proyek. Khusus beranda depan awal (`!hasSearched`), watermark latar global tidak dirender agar beranda tetap bersih.
- Opasitas watermark pada permukaan terang dikalibrasi rendah (`0.06` sampai `0.08` dengan `mix-blend-multiply`) sehingga seluruh teks utama tetap memenuhi rasio kontras WCAG AA (`>= 4.5:1`).
- Setiap harga yang berasal dari referensi katalog Honda Cengkareng wajib menampilkan label atribusi eksplisit `"Harga dari katalog hondacengkareng.com"` agar tidak tertukar dengan harga resmi gudang Menara Agung Padang Panjang.
- Seluruh fitur ekspor/unduhan di masa depan (CSV, PDF, maupun laporan gambar) wajib merujuk ke utilitas terpusat di `src/utils/watermark.ts`.

## Aksesibilitas Kontrol Ikon
- Semua tombol ikon wajib berupa native `<button type="button">` dengan `cursor-pointer` (atau `cursor-not-allowed` saat nonaktif), target sentuh minimum `44x44px`, `aria-label` berbahasa Indonesia, `title` tooltip, serta `aria-hidden="true"` pada SVG ikon.
- Teks tetap ditampilkan pada kontrol yang berpotensi ambigu bila hanya berupa ikon: label tab (`Semua`, `Fast Moving`, `Slow Moving`), tombol submit form utama, dan label status (`Tersedia`, `Kritis`, `Tidak Tersedia`, `Belum Diatur`, `Berhasil`, `Sebagian Gagal`, `Gagal`).

## Ikon yang Diizinkan (Lucide, `strokeWidth={1.75}`)
- `Search`: ikon cari di sisi kiri kolom pencarian.
- `Paperclip`: ikon klip di sisi kanan kolom pencarian untuk mengunggah foto dari perangkat.
- `Camera`: ikon kamera di sisi kanan kolom pencarian untuk membuka viewfinder kamera langsung.
- `SwitchCamera`: tombol ganti kamera depan/belakang pada `CameraModal` saat perangkat memiliki lebih dari satu kamera.
- `Table`: tombol pembuka panel Daftar Part di pojok kanan atas.
- `Lock`: tombol Login Admin Gudang saat belum masuk.
- `ShieldCheck`: tombol pembuka ruang kerja Admin Asist saat admin sudah masuk.
- `Bell`: tombol notifikasi stok menipis di pojok kanan atas.
- `LogOut`: tombol keluar sesi admin pada header Admin Asist dan modal akun.
- `Upload`: tombol pembuka modal Upload Data Baru di header Admin Asist.
- `FileClock`: tombol pembuka panel Riwayat Upload di header Admin Asist.
- `CloudDownload`: tombol sinkronisasi batch harga referensi Honda Cengkareng dan alias AI (10 part/batch) di header Admin Asist.
- `LayoutGrid`: tombol pembuka modal Peta Rak Gudang (Ruang A Sparepart Fast/Slow `A-01-XXX`/`A-02-XXX` serta 22 kode rak standar Aksesoris & Apparel lintas 4 zona) di header Admin Asist.
- `Pencil`: tombol aksi edit cepat satu baris part di tabel Admin Asist (termasuk deteksi bentrok rak dummy via `RackCollisionModal` sesuai R-31 agar kode rak part sebenarnya dapat mengambil alih slot rak dummy dengan memindahkan part dummy ke slot kosong berikutnya).
- `Download`: tombol unduh template CSV gudang pada modal Upload Data Baru.
- `History`: ikon item riwayat pencarian di dropdown riwayat.
- `Trash2`: tombol hapus riwayat pencarian.
- `X`: tombol tutup modal/panel, hapus teks pencarian, dan hapus thumbnail foto terpilih.
- `RefreshCw`: tombol muat ulang kode captcha acak pada modal Login.
- `Eye` / `EyeOff`: toggle tampilkan/sembunyikan password dan PIN 12 digit pada modal Login dan Ubah Kredensial.
- `ChevronDown` / `ChevronUp`: toggle buka/tutup detail baris gagal pada Riwayat Upload.
- `Pause` / `Play`: tombol aksesibel jeda dan jalankan ulang animasi gradien latar beranda (`> 5 detik`, kepatuhan R-39).
- `QrCode`: indikator visual langkah verifikasi kode QR PC-ke-HP pada Langkah 3 registrasi admin (R-31: memberi penanda visual langsung untuk pemindaian kamera HP).
- `Check`: tanda centang konfirmasi sukses satu layar penuh pada perangkat HP setelah verifikasi QR disetujui (R-31: umpan balik penyelesaian instan tanpa distraksi teks panjang di layar HP).

## Pembacaan Stok Sejajar & Loader Logo Minimalis (R-31)
- Kartu hasil pencarian (`ResultCard.tsx`) menampilkan angka stok langsung di sebelah kanan nama resmi part (`Stok : 0`, `Stok : 10`) menggunakan `tabular-nums` tanpa badge status (`Belum Diatur` / `Belum ada di Honda Menara Agung Padang Panjang`) agar petugas gudang langsung membaca ketersediaan kuantitas dalam satu baris pandang (R-31).
- Layar pemuatan pencarian (`SearchLoadingState.tsx`) mengganti kalimat teks proses AI dengan animasi pudar keluar-masuk (`opacity` & `scale` halus via GSAP dengan dukungan `prefers-reduced-motion`) pada logo resmi `PAP1_nobackground.webp` serta penghitung persentase `tabular-nums` (`0%` s.d. `100%`) tepat di bawahnya agar fokus visual bersih tanpa teks penjelasan berlapis (R-31).
- Penanda varian pengereman/fitur (`Varian: ABS`, `Varian: CBS`, `Varian: ISS`, `Varian: TOKICO`, `Varian: NISSIN`), label paket kelengkapan (`Paket: V-Belt Saja`, `Paket: V-Belt Set + Roller`, `Pelengkap servis: Gemuk rem`), serta daftar kode substitusi (`Substitusi: 22535K16A40` dalam `tabular-nums`) pada `ResultCard.tsx` membedakan suku cadang berdasarkan sistem kaliper maupun isi paket secara langsung di samping pembacaan stok sejajar (R-31).
- Pita klarifikasi model motor (`correctionNote` pada `App.tsx`) menampilkan pemberitahuan kontras tinggi (`#78350F` di atas `#FFFBEB`, rasio kontras WCAG AA `> 8:1`) tepat di bawah `Dicari sebagai:` ketika pengguna mencari kubikasi/model yang tidak ada di lini resmi Honda Indonesia (seperti `CB 160` yang diarahkan ke `CB150R` dan `CB150X`) agar hasil pencarian tetap transparan dan tidak membingungkan petugas gudang (R-31).
- Daftar kompatibilitas motor dan tahun terstruktur (`compatibleDetails` pada `ResultCard.tsx`) menampilkan baris berformat `Cocok untuk: <Nama Motor>. tahun : <YYYY, YYYY, ...>` dengan `tabular-nums`, menonjolkan 2 tipe paling relevan terlebih dahulu serta menyediakan tombol aksesibel `min-h-[44px]` (`"Lihat X motor lainnya"` / `"Sembunyikan"`) agar daftar motor yang banyak tetap rapi tanpa luapan horizontal pada layar `375px` (R-31).
- Pita saran teknisi bengkel (`workshopAdvisory` pada `App.tsx`) menggunakan latar netral `#F4F4F5` dengan border `#E4E4E7` dan teks `#27272A` tepat di bawah header `"Dicari sebagai:"` (atau banner koreksi) agar saran lintas generasi AHASS terbaca jelas tanpa menambah warna aksen atau kebisingan visual (R-31).
- Label sekunder grup platform (`fitmentGroup` pada `ResultCard.tsx`) menampilkan baris `Tipe motor: <grup>` hanya ketika bernilai unik terhadap baris pertama `compatibleDetails` agar identifikasi generasi motor seperti BeAT Karbu vs BeAT eSP tetap ringkas tanpa duplikasi (R-31).
