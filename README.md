# Alkarmo

Seyahat acenteleri için rezervasyon, operasyon, müşteri ve ön muhasebe uygulaması. Node.js, Preact ve PostgreSQL ile geliştirildi.

## Yerel kurulum

Node.js 20.10 veya üzeri gerekli.

```sh
npm ci
npm run build
npm run local
```

Panel localhost:3000 adresinde açılır.

Docker ile kurulum için .env.example dosyasını .env olarak kopyalayıp kendi ayarlarınızı girin, ardından:

```sh
docker compose up -d --build
```

Gerçek müşteri verileri, veritabanı, yedekler ve anahtarlar bu depoda bulunmaz. İsteğe bağlı metin çözümleme ve WhatsApp entegrasyonu ortam değişkenleriyle etkinleştirilir.
