export function normalizeCatalogText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

export function cleanCatalogText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function foldCatalogSearch(value: string): string {
  return normalizeCatalogText(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[\p{Pd}\p{P}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
