// بيتحمّل قبل أي كود (node -r) في `npm test`:
// لازم NODE_ENV=test يتحدد قبل ما app.module يقرا الإعدادات وقت الـ import.
// بديل لـ "NODE_ENV=test node ..." اللي ما بتشتغلش على Windows.
process.env.NODE_ENV = 'test';
