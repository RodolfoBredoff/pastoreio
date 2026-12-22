// Limites da importação de planilha (Req. 12.5; design, "Importação de planilha" e tabela de erros).
// O portal confere antes de ler e de enviar; a API confere de novo no corpo da requisição.

export const IMPORT_LIMITS = {
  /** Linhas de dados (sem o cabeçalho) por planilha e por requisição. */
  maxRows: 2000,
  /**
   * Tamanho máximo do arquivo, conferido pelo portal antes de ler. A API usa o mesmo valor para o
   * corpo JSON das rotas de importação (`jsonByteLength`): só nome, telefone e endereço vão no
   * corpo, então uma planilha dentro do limite cabe nele. O portal pode conferir o corpo com a mesma
   * função antes de enviar.
   */
  maxBytes: 5 * 1024 * 1024,
  /**
   * Tags aplicadas aos visitantes de uma importação. Cada tag acrescenta uma linha por visitante e
   * diminui o lote (`importBatchSize` na API): com 5 tags e 2.000 linhas são 5 lotes, cerca de 10 s,
   * dentro dos 29 s da Lambda; com 50 seriam 37 lotes e a importação passaria do tempo.
   */
  maxTags: 5,
} as const;

/** Mensagem da tabela de erros do design para planilha grande demais ou com linhas demais. */
export const IMPORT_LIMIT_MESSAGE = 'Limite: 5 MB e 2.000 linhas';

/** Mensagem para mais de `IMPORT_LIMITS.maxTags` tags na importação (portal e API). */
export const IMPORT_TAGS_LIMIT_MESSAGE = `Escolha no máximo ${IMPORT_LIMITS.maxTags} tags por importação`;

/** Bytes do texto em UTF-8 (o mesmo que `TextEncoder` daria; o `shared` não depende de DOM nem de Node). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4; // par substituto: um ponto de código fora do plano básico
      i++;
    } else bytes += 3; // inclui substituto isolado, que vira U+FFFD
  }
  return bytes;
}

/** Tamanho em bytes (UTF-8) de um valor depois de `JSON.stringify`, como ele vai no corpo da requisição. */
export function jsonByteLength(value: unknown): number {
  const text = JSON.stringify(value);
  return text === undefined ? 0 : utf8ByteLength(text);
}
