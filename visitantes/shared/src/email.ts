// Chave de unicidade do e-mail: `users.email_key` (Req. 4.2) e a linha de `login_throttle` (Req. 3.3).
//
// Regra: sem espaços nas bordas, em minúsculas e em NFC. Duas grafias do mesmo e-mail que diferem só
// nisso ("Ana@Igreja.org " e "ana@igreja.org", ou "josé@x" com o "é" composto ou decomposto) dão a
// mesma chave, então o login, o bloqueio por tentativas e a checagem de e-mail repetido tratam as
// duas como o mesmo endereço.
//
// - Minúsculas com `toLowerCase()`, sem locale: o resultado é o mesmo no Node e em qualquer navegador.
//   Não há case folding completo (o `nameKey` passa por maiúsculas antes): "straße@x" e "strasse@x"
//   podem ser caixas de correio diferentes e continuam com chaves diferentes.
// - NFC no fim, para que a chave seja idempotente: `emailKey(emailKey(x)) === emailKey(x)`.
// - O formato não é conferido aqui. O login aceita qualquer texto (o `loginSchema` não checa o formato,
//   de propósito) e o cadastro confere o formato no esquema.
//
// Tamanho: a chave pode ter mais caracteres que o e-mail. "İ" (U+0130) vira "i" + ponto combinante
// e alguns caracteres se decompõem em NFC. Um e-mail de 254 caracteres (`LIMITS.email`) pode dar
// uma chave maior que as colunas `varchar(254)`, então quem grava a chave precisa conferir o tamanho.
export function emailKey(email: string): string {
  return email.trim().toLowerCase().normalize('NFC');
}
