#!/bin/sh
# Yedekleri sunucu dışına kopyalama örneği (cron ile her gece 04:00'te çalıştırın).
# rclone ile herhangi bir bulut depolamaya (S3, Backblaze B2, Google Drive vb.) kopyalar.
#   crontab -e  →  0 4 * * * /opt/fts-crm/deploy/offsite-backup.sh >> /var/log/fts-offsite.log 2>&1
set -eu
SRC_VOLUME=fts-crm_app-data                  # docker volume adı
REMOTE=${REMOTE:-yedek:fts-crm-yedekler}     # rclone config ile tanımladığınız hedef
TMP=$(mktemp -d)
docker run --rm -v "$SRC_VOLUME":/data:ro -v "$TMP":/out alpine sh -c 'cp /data/backups/* /out/ 2>/dev/null || true'
rclone copy "$TMP" "$REMOTE" --max-age 3d
rm -rf "$TMP"
echo "$(date -Iseconds) uzak yedek kopyalandı"
