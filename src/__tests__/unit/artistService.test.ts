import { ArtistService } from "../../services/artistService";

describe("ArtistService", () => {
  it("encontra artista existente mesmo quando a busca varia em acentos ou travessão", async () => {
    const hcc = {
      id: "artist-hcc",
      name: "HCC - Hinário Para o Culto Cristão",
      normalizedName: "hcc - hinário para o culto cristão",
      imageUrl: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const other = {
      id: "artist-cc",
      name: "Cantor Cristão",
      normalizedName: "cantor cristão",
      imageUrl: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const repository = {
      findMatching: jest.fn(async (search: string) => (search ? [] : [other, hcc])),
    };

    const service = new ArtistService(repository as never);
    const result = await service.list({ search: "HCC – Hinario Para o Culto Cristao", page: 1, limit: 10 });

    expect(repository.findMatching).toHaveBeenNthCalledWith(1, "hcc – hinario para o culto cristao");
    expect(repository.findMatching).toHaveBeenNthCalledWith(2, "");
    expect(result.items.map((item) => item.id)).toEqual(["artist-hcc"]);
    expect(result.pagination.total).toBe(1);
  });
});
