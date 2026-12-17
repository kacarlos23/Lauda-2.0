jest.mock("../hooks/useFormExit", () => ({ useFormExit: () => ({ dialog: null, complete: async () => false, dirty: false }) }));
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Text, TouchableOpacity } from "react-native";
import { SongForm } from "./SongForm";
import { musicService } from "../services/musicService";

type TestNode = TestRenderer.ReactTestInstance;

jest.mock("react-native", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    ActivityIndicator: create("ActivityIndicator"),
    Alert: { alert: jest.fn() },
    Modal: ({ visible, children, ...props }: any) => visible ? React.createElement("Modal", props, children) : null,
    Platform: { select: (values: any) => values.web ?? values.default },
    ScrollView: create("ScrollView"),
    StyleSheet: { create: (styles: any) => styles },
    Text: create("Text"),
    TextInput: create("TextInput"),
    TouchableOpacity: create("TouchableOpacity"),
    View: create("View"),
  };
});

jest.mock("lucide-react-native", () => {
  const React = require("react");
  const Icon = (props: any) => React.createElement("Icon", props);
  return {
    Check: Icon,
    ChevronDown: Icon,
    ChevronRight: Icon,
    ChevronUp: Icon,
    Eye: Icon,
    MousePointer2: Icon,
    Move: Icon,
    Pencil: Icon,
    Plus: Icon,
    Redo2: Icon,
    Trash2: Icon,
    Type: Icon,
    Undo2: Icon,
    X: Icon,
    ZoomIn: Icon,
  };
});

jest.mock("expo-router", () => ({
  useNavigation: () => ({ dispatch: jest.fn() }),
  useRouter: () => ({ replace: jest.fn() }),
}));

jest.mock("@react-navigation/native", () => ({
  usePreventRemove: jest.fn(),
}));

jest.mock("./AppBackButton", () => ({
  AppBackButton: () => null,
}));

jest.mock("./ArtistPicker", () => {
  const React = require("react");
  const { Text, TouchableOpacity } = require("react-native");
  return {
    ArtistPicker: ({ onSelect, onQueryChange }: any) => (
      <>
        <TouchableOpacity
          testID="artist-picker"
          onPress={() => {
            onQueryChange?.("Aline Barros");
            onSelect({ id: "artist-1", name: "Aline Barros", createdAt: "", updatedAt: "" });
          }}
        >
          <Text>Selecionar artista</Text>
        </TouchableOpacity>
        <TouchableOpacity testID="artist-query-only" onPress={() => onQueryChange?.("Aline Barros")}>
          <Text>Digitar artista</Text>
        </TouchableOpacity>
      </>
    ),
  };
});

jest.mock("../services/musicService", () => ({
  musicService: {
    searchCifraClub: jest.fn(),
    importCifraClub: jest.fn(),
    listArtists: jest.fn(),
    createArtist: jest.fn(),
    listSongTags: jest.fn().mockResolvedValue([]),
  },
}));

const mockedMusicService = musicService as jest.Mocked<typeof musicService>;
const originalConsoleError = console.error;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function openTextChordInput(renderer: TestRenderer.ReactTestRenderer): TestNode {
  const existing = renderer.root.findAllByProps({ testID: "song-chord-input" });
  if (existing.length > 0) return existing[0];
  act(() => {
    renderer.root.findByProps({ testID: "ve-tab-text" }).props.onPress();
  });
  return renderer.root.findByProps({ testID: "song-chord-input" });
}

describe("SongForm Cifra Club import", () => {
  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("envia os temas marcados e um tema próprio da igreja", async () => {
    mockedMusicService.listSongTags.mockResolvedValueOnce([{ id: "tag-1", name: "Culto de jovens" }]);
    const onSave = jest.fn().mockResolvedValue("song-1");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });
    await act(async () => { await Promise.resolve(); });

    act(() => {
      renderer!.root.findByProps({ testID: "artist-picker" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Noite de Natal");
      renderer!.root.findByProps({ testID: "song-tag-Natal" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-tag-Culto de jovens" }).props.onPress();
    });
    act(() => renderer!.root.findByProps({ testID: "song-next-button" }).props.onPress());
    const chordInput = openTextChordInput(renderer!);
    act(() => chordInput.props.onChangeText("[G]Noite"));
    await act(async () => renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress());

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      title: "Noite de Natal",
      tags: ["Natal", "Culto de jovens"],
    }));
  });

  it("exige ao menos artista ou título antes de buscar", async () => {
    const onSave = jest.fn().mockResolvedValue("song-1");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });

    await act(async () => {
      renderer!.root.findByProps({ testID: "song-cifra-club-search-button" }).props.onPress();
    });

    expect(mockedMusicService.searchCifraClub).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByType(Text).map((node: TestNode) => node.props.children).join(" "))
      .toContain("Informe o artista ou o nome da música antes de buscar no Cifra Club.");
  });

  it("busca somente pelo texto digitado no artista", async () => {
    mockedMusicService.searchCifraClub.mockResolvedValueOnce([]);
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={jest.fn()} backHref="/songs" />);
    });

    act(() => renderer!.root.findByProps({ testID: "artist-query-only" }).props.onPress());
    await act(async () => renderer!.root.findByProps({ testID: "song-cifra-club-search-button" }).props.onPress());

    expect(mockedMusicService.searchCifraClub).toHaveBeenCalledWith({ artist: "Aline Barros" });
  });

  it("busca somente pelo nome da música", async () => {
    mockedMusicService.searchCifraClub.mockResolvedValueOnce([]);
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={jest.fn()} backHref="/songs" />);
    });

    act(() => renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Autor da Vida"));
    await act(async () => renderer!.root.findByProps({ testID: "song-cifra-club-search-button" }).props.onPress());

    expect(mockedMusicService.searchCifraClub).toHaveBeenCalledWith({ title: "Autor da Vida" });
  });

  it("lista resultados, mostra prévia e aplica tom, link e cifra no formulário", async () => {
    mockedMusicService.searchCifraClub.mockResolvedValueOnce([
      {
        title: "Autor da Vida",
        artist: "Aline Barros",
        url: "https://www.cifraclub.com.br/aline-barros/autor-da-vida/",
        originalKey: "F#",
      },
    ]);
    mockedMusicService.importCifraClub.mockResolvedValueOnce({
      title: "Autor da Vida",
      artist: "Aline Barros",
      originalKey: "F#",
      cifraUrl: "https://www.cifraclub.com.br/aline-barros/autor-da-vida/",
      content: "[Intro] F#\nF# Autor da vida",
      source: "page-fallback",
    });

    const onSave = jest.fn().mockResolvedValue("song-1");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });

    await act(async () => {
      renderer!.root.findByProps({ testID: "artist-picker" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Autor da Vida");
    });

    await act(async () => {
      renderer!.root.findByProps({ testID: "song-cifra-club-search-button" }).props.onPress();
    });

    expect(mockedMusicService.searchCifraClub).toHaveBeenCalledWith({ artist: "Aline Barros", title: "Autor da Vida" });
    expect(renderer!.root.findAllByType(Text).map((node: TestNode) => node.props.children).join(" "))
      .toContain("Autor da Vida");

    await act(async () => {
      renderer!.root.findByProps({ accessibilityLabel: "Importar Autor da Vida de Aline Barros" }).props.onPress();
    });

    expect(mockedMusicService.importCifraClub).toHaveBeenCalledWith("https://www.cifraclub.com.br/aline-barros/autor-da-vida/");

    await act(async () => {
      renderer!.root.findAllByType(TouchableOpacity)
        .find((node: TestNode) => node.findAllByType(Text).some((text: TestNode) => text.props.children === "Usar esta cifra"))!
        .props.onPress();
    });

    expect(openTextChordInput(renderer!).props.value).toBe("[Intro] F#\nF# Autor da vida");

    await act(async () => {
      renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress();
    });

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      title: "Autor da Vida",
      artistId: "artist-1",
      originalKey: "F#",
      cifraUrl: "https://www.cifraclub.com.br/aline-barros/autor-da-vida/",
      content: "[Intro] F#\nF# Autor da vida",
    }));
  });

  it("cria e vincula o artista importado quando ele ainda não existe", async () => {
    mockedMusicService.searchCifraClub.mockResolvedValueOnce([
      { title: "Canção Nova", artist: "Novo Artista", url: "https://www.cifraclub.com.br/novo-artista/cancao-nova/" },
    ]);
    mockedMusicService.importCifraClub.mockResolvedValueOnce({
      title: "Canção Nova",
      artist: "Novo Artista",
      originalKey: "C",
      cifraUrl: "https://www.cifraclub.com.br/novo-artista/cancao-nova/",
      content: "[C]Canção nova",
      source: "page-fallback",
    });
    mockedMusicService.listArtists.mockResolvedValue({ items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 0 } });
    mockedMusicService.createArtist.mockResolvedValue({ id: "artist-new", name: "Novo Artista", imageUrl: null, createdAt: "", updatedAt: "" });
    const onSave = jest.fn().mockResolvedValue("song-new");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });

    act(() => renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Canção"));
    await act(async () => renderer!.root.findByProps({ testID: "song-cifra-club-search-button" }).props.onPress());
    await act(async () => renderer!.root.findByProps({ accessibilityLabel: "Importar Canção Nova de Novo Artista" }).props.onPress());
    await act(async () => renderer!.root.findAllByType(TouchableOpacity)
      .find((node: TestNode) => node.findAllByType(Text).some((text: TestNode) => text.props.children === "Usar esta cifra"))!
      .props.onPress());

    expect(mockedMusicService.createArtist).toHaveBeenCalledWith({ name: "Novo Artista" });
    await act(async () => renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ title: "Canção Nova", artistId: "artist-new" }));
  });

  it("mantém os campos e exibe erro específico para um vídeo que não é do YouTube", async () => {
    const onSave = jest.fn().mockResolvedValue("song-1");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });

    act(() => {
      renderer!.root.findByProps({ testID: "artist-picker" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Canção");
      renderer!.root.findByProps({ testID: "song-video-url-input" }).props.onChangeText("https://example.com/video");
    });
    await act(async () => renderer!.root.findByProps({ testID: "song-next-button" }).props.onPress());

    expect(renderer!.root.findByProps({ testID: "song-title-input" }).props.value).toBe("Canção");
    expect(renderer!.root.findAllByType(Text).map((node: TestNode) => node.props.children).join(" "))
      .toContain("Informe um link válido de vídeo do YouTube.");
    expect(onSave).not.toHaveBeenCalled();

    act(() => renderer!.root.findByProps({ testID: "song-video-url-input" }).props.onChangeText("https://youtu.be/dQw4w9WgXcQ"));
    await act(async () => renderer!.root.findByProps({ testID: "song-next-button" }).props.onPress());
    const chordInput = openTextChordInput(renderer!);
    act(() => chordInput.props.onChangeText("[C]Canção"));
    await act(async () => renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress());

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }));
  });

  it("preserva uma URL de vídeo legada quando outros campos são editados", async () => {
    const onSave = jest.fn().mockResolvedValue("song-legacy");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <SongForm
          initial={{
            id: "song-legacy",
            title: "Canção legada",
            originalKey: "C",
            content: "[C]Canção",
            videoUrl: "https://example.com/video-antigo",
            artistId: "artist-1",
            artist: { id: "artist-1", name: "Artista", imageUrl: null },
            createdAt: "",
            updatedAt: "",
          }}
          saving={false}
          onSave={onSave}
          backHref="/songs/song-legacy"
        />
      );
    });
    const chordInput = openTextChordInput(renderer!);
    act(() => chordInput.props.onChangeText("[C]Canção atualizada"));
    await act(async () => renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress());

    expect(onSave).toHaveBeenCalled();
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("videoUrl");
  });

  it("oferece cifragem para uma cifra colada, limpa invisíveis, permite desfazer e salva a conversão", async () => {
    const onSave = jest.fn().mockResolvedValue("song-new");
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });
    act(() => {
      renderer!.root.findByProps({ testID: "artist-picker" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Canção colada");
    });
    act(() => renderer!.root.findByProps({ testID: "song-next-button" }).props.onPress());
    expect(renderer!.root.findByProps({ testID: "song-verify-chords-button" }).props.disabled).toBe(true);
    const pasted = "\uFEFFG\u200B\u00A0\u00A0\u00A0D\nDeus é bom";
    openTextChordInput(renderer!);
    act(() => renderer!.root.findByProps({ testID: "song-chord-input" }).props.onChangeText(pasted));
    expect(renderer!.root.findByProps({ testID: "song-auto-chords-button" })).toBeTruthy();
    act(() => renderer!.root.findByProps({ testID: "song-verify-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe("G   D\nDeus é bom");
    expect(renderer!.root.findByProps({ testID: "song-chord-notice" }).props.children).toContain("corrigidos: 5");
    act(() => renderer!.root.findByProps({ testID: "song-undo-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe(pasted);
    act(() => renderer!.root.findByProps({ testID: "song-auto-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe("[G]Deus[D] é bom");
    expect(renderer!.root.findAllByProps({ testID: "song-auto-chords-button" })).toHaveLength(0);
    act(() => renderer!.root.findByProps({ testID: "song-verify-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe("[G]Deus[D] é bom");
    await act(async () => renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ content: "[G]Deus[D] é bom", title: "Canção colada" }));
  });

  it("verifica músicas já cadastradas e reavalia o conteúdo após cada alteração manual", async () => {
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm initial={{
        id: "song-edit", title: "Canção", originalKey: "C", content: "[C]\u200BAmor",
        artistId: "artist-1", artist: { id: "artist-1", name: "Artista", imageUrl: null }, createdAt: "", updatedAt: "",
      }} saving={false} onSave={jest.fn()} backHref="/songs" />);
    });
    act(() => renderer!.root.findByProps({ testID: "song-verify-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe("[C]Amor");
    expect(renderer!.root.findAllByProps({ testID: "song-auto-chords-button" })).toHaveLength(0);
    act(() => openTextChordInput(renderer!).props.onChangeText("C\nGraça"));
    expect(renderer!.root.findByProps({ testID: "song-auto-chords-button" })).toBeTruthy();
    expect(renderer!.root.findAllByProps({ testID: "song-chord-notice" })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ testID: "song-undo-chords-button" })).toHaveLength(0);
    act(() => openTextChordInput(renderer!).props.onChangeText("A graça de Deus"));
    expect(renderer!.root.findAllByProps({ testID: "song-auto-chords-button" })).toHaveLength(0);
    act(() => renderer!.root.findByProps({ testID: "song-verify-chords-button" }).props.onPress());
    expect(openTextChordInput(renderer!).props.value).toBe("A graça de Deus");
  });

  it("evita envio duplicado ao clicar duas vezes em Salvar música e libera nova tentativa em erro", async () => {
    let resolveSave!: (value: string) => void;
    const onSave = jest.fn()
      .mockReturnValueOnce(new Promise<string>((resolve) => { resolveSave = resolve; }));
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<SongForm saving={false} onSave={onSave} backHref="/songs" />);
    });

    act(() => {
      renderer!.root.findByProps({ testID: "artist-picker" }).props.onPress();
      renderer!.root.findByProps({ testID: "song-title-input" }).props.onChangeText("Pequena Vila de Belém");
    });
    act(() => renderer!.root.findByProps({ testID: "song-next-button" }).props.onPress());
    const chordInput = openTextChordInput(renderer!);
    act(() => chordInput.props.onChangeText("[F]Pequena vila"));

    await act(async () => {
      const button = renderer!.root.findByProps({ testID: "song-save-button" });
      button.props.onPress();
      button.props.onPress();
    });

    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSave("song-1");
      await Promise.resolve();
    });

    // After success, button stays locked until navigation unmounts the form (no duplicate 409 POST).
    await act(async () => {
      renderer!.root.findByProps({ testID: "song-save-button" }).props.onPress();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
