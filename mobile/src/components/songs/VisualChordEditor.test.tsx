import React, { useState } from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { VisualChordEditor } from "./VisualChordEditor";

type TestNode = TestRenderer.ReactTestInstance;

jest.mock("react-native", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    Modal: ({ visible, children, ...props }: any) =>
      visible ? React.createElement("Modal", props, children) : null,
    Platform: { OS: "android", select: (values: any) => values.android ?? values.default },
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

const originalConsoleError = console.error;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function ControlledEditor({
  initialValue,
  originalKey = "C",
  disabled = false,
  onChangeSpy,
}: {
  initialValue: string;
  originalKey?: string;
  disabled?: boolean;
  onChangeSpy?: (next: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <VisualChordEditor
      value={value}
      originalKey={originalKey}
      disabled={disabled}
      onChange={(next) => {
        onChangeSpy?.(next);
        setValue(next);
      }}
    />
  );
}

function allText(renderer: TestRenderer.ReactTestRenderer): string {
  return renderer.root
    .findAllByType(Text)
    .map((node: TestNode) => (Array.isArray(node.props.children) ? node.props.children.join("") : node.props.children))
    .filter((item) => item !== undefined && item !== null)
    .join(" ");
}

describe("VisualChordEditor (nativo Android/iOS)", () => {
  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("permite iniciar pela letra em músicas vazias e entrar no editor visual por toque", async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<ControlledEditor initialValue="" />);
    });

    expect(renderer.root.findByProps({ testID: "visual-start-chording" }).props.disabled).toBe(true);
    act(() => {
      renderer.root.findByProps({ testID: "visual-initial-lyrics" }).props.onChangeText("Vou te cantar");
    });
    expect(renderer.root.findByProps({ testID: "visual-start-chording" }).props.disabled).toBe(false);

    act(() => {
      renderer.root.findByProps({ testID: "visual-start-chording" }).props.onPress();
    });

    expect(renderer.root.findByProps({ testID: "visual-sheet" })).toBeTruthy();
  });

  it("adiciona acorde customizado validado, insere por toque, edita, move, remove e suporta desfazer/refazer", async () => {
    const changes: string[] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ControlledEditor
          initialValue={"[C]Vou te cantar\nCom todo coração"}
          onChangeSpy={(next) => changes.push(next)}
        />,
      );
    });

    // Tenta adicionar acorde inválido e depois válido
    act(() => {
      renderer.root.findByProps({ testID: "visual-toggle-add-chord" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-new-chord" }).props.onChangeText("Invalido");
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-add-chord-submit" }).props.onPress();
    });
    expect(renderer.root.findByProps({ testID: "visual-editor-error" })).toBeTruthy();

    act(() => {
      renderer.root.findByProps({ testID: "visual-new-chord" }).props.onChangeText("F♯m7(♭5)");
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-add-chord-submit" }).props.onPress();
    });
    expect(renderer.root.findByProps({ testID: "visual-palette-chord-F#m7(b5)" })).toBeTruthy();

    // Insere o acorde selecionado na letra da linha 0 na posição 10 ("can[F#m7(b5)]tar")
    act(() => {
      renderer.root.findByProps({ testID: "visual-letter-0-10" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("[C]Vou te can[F#m7(b5)]tar\nCom todo coração");

    // Insere no fim da linha 1
    act(() => {
      renderer.root.findByProps({ testID: "visual-line-end-1" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("[C]Vou te can[F#m7(b5)]tar\nCom todo coração[F#m7(b5)]");

    // Seleciona acorde existente [C] na linha 0 e troca por Am7
    act(() => {
      renderer.root.findByProps({ testID: "visual-chord-0-0" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-replace-chord-input" }).props.onChangeText("Am7");
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-replace-chord-btn" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("[Am7]Vou te can[F#m7(b5)]tar\nCom todo coração[F#m7(b5)]");

    // Move [Am7] da linha 0 para a posição 0 da linha 1
    act(() => {
      renderer.root.findByProps({ testID: "visual-chord-0-0" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-move-chord-btn" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-letter-1-0" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te can[F#m7(b5)]tar\n[Am7]Com todo coração[F#m7(b5)]");

    // Remove [Am7] da linha 1
    act(() => {
      renderer.root.findByProps({ testID: "visual-chord-1-0" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-remove-chord-btn" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te can[F#m7(b5)]tar\nCom todo coração[F#m7(b5)]");

    // Desfazer e refazer
    act(() => {
      renderer.root.findByProps({ testID: "visual-undo-button" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te can[F#m7(b5)]tar\n[Am7]Com todo coração[F#m7(b5)]");

    act(() => {
      renderer.root.findByProps({ testID: "visual-redo-button" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te can[F#m7(b5)]tar\nCom todo coração[F#m7(b5)]");

    // Alternar ampliar/reduzir letras e adicionar linha
    act(() => {
      renderer.root.findByProps({ testID: "visual-zoom-toggle" }).props.onPress();
    });
    expect(allText(renderer)).toContain("Reduzir letras");
    act(() => {
      renderer.root.findByProps({ testID: "visual-add-line" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te can[F#m7(b5)]tar\nCom todo coração[F#m7(b5)]\n");
  });

  it("edita letra da linha preservando acordes ou avisando quando acordes serão removidos", async () => {
    const changes: string[] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ControlledEditor
          initialValue={"Vou te [G]cantar"}
          onChangeSpy={(next) => changes.push(next)}
        />,
      );
    });

    act(() => {
      renderer.root.findByProps({ testID: "visual-edit-line-0" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-lyric-edit-input" }).props.onChangeText("Vou te ");
    });
    expect(allText(renderer)).toContain("Este trecho contém 1 acorde(s): G");

    act(() => {
      renderer.root.findByProps({ testID: "visual-apply-lyrics" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("Vou te ");
  });

  it("remove linha vazia diretamente e pede confirmação para linha com conteúdo", async () => {
    const changes: string[] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ControlledEditor
          initialValue={"[C]Linha um\n\n[G]Linha dois"}
          onChangeSpy={(next) => changes.push(next)}
        />,
      );
    });

    // Linha 1 (vazia) é removida sem modal
    act(() => {
      renderer.root.findByProps({ testID: "visual-remove-line-1" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("[C]Linha um\n[G]Linha dois");

    // Linha 0 (com conteúdo) abre modal de confirmação
    act(() => {
      renderer.root.findByProps({ testID: "visual-remove-line-0" }).props.onPress();
    });
    expect(allText(renderer)).toContain("Remover linha 1?");
    act(() => {
      renderer.root.findByProps({ testID: "visual-confirm-remove-line" }).props.onPress();
    });
    expect(changes[changes.length - 1]).toBe("[G]Linha dois");
  });

  it("detecta cifra tradicional acima da letra, exibe conferência e aplica conversão para edição visual", async () => {
    const changes: string[] = [];
    const legacy = "Intro\nC  G/B (2x)\n\nC      G\nVou te cantar\n";
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ControlledEditor initialValue={legacy} onChangeSpy={(next) => changes.push(next)} />,
      );
    });

    expect(allText(renderer)).toContain("Esta cifra usa acordes acima da letra.");
    act(() => {
      renderer.root.findByProps({ testID: "visual-open-conversion" }).props.onPress();
    });
    act(() => {
      renderer.root.findByProps({ testID: "visual-conversion-details-toggle" }).props.onPress();
    });
    expect(renderer.root.findByProps({ testID: "visual-conversion-source" })).toBeTruthy();

    act(() => {
      renderer.root.findByProps({ testID: "visual-apply-conversion" }).props.onPress();
    });

    expect(changes[changes.length - 1]).toBe("Intro\n[C]  [G/B] (2x)\n\n[C]Vou te [G]cantar\n");
    expect(renderer.root.findByProps({ testID: "visual-sheet" })).toBeTruthy();
  });

  it("alterna entre Visual, Texto ChordPro e Prévia preservando blocos protegidos", async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ControlledEditor initialValue={"{comment: Refrão}\n[C]Aleluia"} originalKey="G" />,
      );
    });

    expect(renderer.root.findByProps({ testID: "visual-protected-0" })).toBeTruthy();
    expect(allText(renderer)).toContain("Refrão");

    act(() => {
      renderer.root.findByProps({ testID: "ve-tab-text" }).props.onPress();
    });
    expect(renderer.root.findByProps({ testID: "song-chord-input" }).props.value).toBe(
      "{comment: Refrão}\n[C]Aleluia",
    );
    expect(allText(renderer)).toContain("/ 100.000 caracteres");

    act(() => {
      renderer.root.findByProps({ testID: "ve-tab-preview" }).props.onPress();
    });
    expect(renderer.root.findByProps({ testID: "visual-preview-panel" })).toBeTruthy();
    expect(allText(renderer)).toContain("COMO A CIFRA SERÁ EXIBIDA · TOM G");
  });
});
