-- ⬆️ تفعيل ترقية باقة المزيد
ALTER TABLE "SystemSettings" ADD COLUMN "moreUpgradeEnabled" BOOLEAN NOT NULL DEFAULT false;
