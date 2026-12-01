-- 🔄 سحب سجل الدخول من البوابة وصل لحد فين
ALTER TABLE "Gate" ADD COLUMN "eventsCursor" DATETIME;
