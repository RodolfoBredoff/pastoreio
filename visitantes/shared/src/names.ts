// Nomes de workflows, etapas, tags e pessoas.

// Caracteres de controle (incluindo tabulação e quebra de linha) e espaços Unicode.
const SPACES = /[\p{Cc}\s]+/gu;

/**
 * Forma canônica para exibir e gravar um nome: NFC, sem caracteres de controle,
 * sem espaços nas bordas e com espaços repetidos trocados por um só.
 */
export function collapseSpaces(text: string): string {
  return text.normalize('NFC').replace(SPACES, ' ').trim();
}

/**
 * Nome limpo com no máximo `max` unidades UTF-16. Como o Postgres conta
 * caracteres (pontos de código), o resultado sempre cabe em `varchar(max)`.
 * Corta sem partir pares substitutos (emoji) e sem deixar espaço no fim.
 */
export function cleanName(name: string, max: number): string {
  const clean = collapseSpaces(name);
  if (clean.length <= max) return clean;
  let out = '';
  for (const ch of clean) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trimEnd();
}

/**
 * Chave de unicidade de um nome (Req. 5.3, 5.6, 8.2): espaços colapsados e
 * minúsculas no locale pt-BR. Passar por maiúsculas antes aproxima o case
 * folding do Unicode, então "ß" e "SS" dão a mesma chave.
 * Os acentos continuam: "Pães" e "Paes" são nomes diferentes.
 */
export function nameKey(name: string): string {
  return collapseSpaces(name).toLocaleUpperCase('pt-BR').toLocaleLowerCase('pt-BR').normalize('NFC');
}
