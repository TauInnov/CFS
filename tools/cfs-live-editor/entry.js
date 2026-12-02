// The code editor for live cells: CodeMirror 6, bundled into one file
// (_ext/cfs_live_static/cfs-live/editor.js) by build.mjs. The page script loads it lazily
// and calls window.CFSLiveEditor.create().
//
// Tokens get the class names Pygments gives them on the static page (k, n,
// mf, s2, c1, ...). The editor sits inside a `.highlight` element, so the
// site's own pygments.css colours it, in light and in dark mode, exactly as
// the code looked before it became editable.

import { EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  EditorView, keymap, drawSelection, highlightSpecialChars,
  ViewPlugin, Decoration, MatchDecorator,
} from "@codemirror/view";
import {
  defaultKeymap, history, historyKeymap, indentWithTab,
} from "@codemirror/commands";
import {
  syntaxHighlighting, indentOnInput, bracketMatching, indentUnit,
} from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { python } from "@codemirror/lang-python";
import { tagHighlighter, tags as t } from "@lezer/highlight";

const pygmentsClasses = tagHighlighter([
  { tag: [t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.keyword], class: "k" },
  { tag: t.operatorKeyword, class: "ow" },
  { tag: [t.bool, t.null], class: "kc" },
  { tag: t.function(t.definition(t.variableName)), class: "nf" },
  { tag: t.definition(t.className), class: "nc" },
  { tag: [t.variableName, t.propertyName], class: "n" },
  { tag: t.number, class: "mf" },
  { tag: [t.string, t.special(t.string)], class: "s2" },
  { tag: t.escape, class: "se" },
  { tag: t.lineComment, class: "c1" },
  { tag: [t.arithmeticOperator, t.compareOperator, t.definitionOperator,
          t.updateOperator, t.bitwiseOperator, t.derefOperator], class: "o" },
  { tag: [t.paren, t.squareBracket, t.brace, t.separator, t.punctuation], class: "p" },
  { tag: t.meta, class: "nd" },
]);

// Pygments colours builtins (print, range, len, ...) as `nb`; lezer does not
// tell them apart, so mark them here.
const BUILTINS = "abs|all|any|bool|dict|divmod|enumerate|filter|float|int|isinstance|" +
  "len|list|map|max|min|open|pow|print|range|reversed|round|set|sorted|str|sum|tuple|type|zip";
const builtinMarks = new MatchDecorator({
  regexp: new RegExp(`\\b(?:${BUILTINS})\\b(?=\\s*\\()`, "g"),
  decoration: Decoration.mark({ class: "nb" }),
});
const builtins = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = builtinMarks.createDeco(view); }
  update(u) { this.decorations = builtinMarks.updateDeco(u, this.decorations); }
}, { decorations: (v) => v.decorations });

// One line can be marked as the line where the last error happened; any edit
// clears the mark.
const setErrorLine = StateEffect.define();
const errorLine = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setErrorLine)) {
        const n = e.value;
        if (!n || n > tr.state.doc.lines) return Decoration.none;
        const from = tr.state.doc.line(n).from;
        return Decoration.set([Decoration.line({ class: "cfs-error-line" }).range(from)]);
      }
    }
    return tr.docChanged ? Decoration.none : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * create(parent, { doc, onChange(code), onRun(), label })
 * returns { view, getCode(), setCode(code), focus(), markErrorLine(n|null) }
 */
function create(parent, opts) {
  const runKeys = [
    { key: "Shift-Enter", run: () => { opts.onRun(); return true; } },
    { key: "Mod-Enter", run: () => { opts.onRun(); return true; } },
  ];
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc,
      extensions: [
        keymap.of(runKeys),
        history(),
        drawSelection(),
        highlightSpecialChars(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        indentUnit.of("    "),
        EditorState.tabSize.of(4),
        python(),
        syntaxHighlighting(pygmentsClasses),
        builtins,
        errorLine,
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.contentAttributes.of({
          dir: "ltr", spellcheck: "false", autocorrect: "off", autocapitalize: "off",
          "aria-label": opts.label || "Python code",
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) opts.onChange(u.state.doc.toString());
        }),
      ],
    }),
  });
  return {
    view,
    getCode: () => view.state.doc.toString(),
    setCode: (code) => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: code },
    }),
    focus: () => view.focus(),
    markErrorLine: (line) => view.dispatch({ effects: setErrorLine.of(line || null) }),
  };
}

window.CFSLiveEditor = { create };
