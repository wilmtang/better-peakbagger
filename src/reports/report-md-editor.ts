// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — CodeMirror source pane for the Markdown trip-report mode.
//
// CodeMirror is only the input surface: GFM syntax highlighting, list
// continuation on Enter, undo history, and line wrapping. It renders nothing.
// The live preview beside it is produced by report-editor.ts from
// report-markup.ts's own allowlisted pipeline, so what the preview shows is
// exactly what will be saved — CodeMirror never parses Markdown into HTML.
//
// Highlighting uses CSS classes (bpb-md-*) styled in report-editor.css, so the
// source pane follows the extension's light/dark theme like every other
// surface.

import { instagramPasteUrl } from './instagram-url.ts';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdownLanguage, markdownKeymap, pasteURLAsLink } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxHighlighting, HighlightStyle, syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const mdHighlight = HighlightStyle.define([
    { tag: tags.heading, class: 'bpb-md-heading' },
    { tag: tags.strong, class: 'bpb-md-strong' },
    { tag: tags.emphasis, class: 'bpb-md-em' },
    { tag: tags.strikethrough, class: 'bpb-md-strike' },
    { tag: tags.monospace, class: 'bpb-md-code' },
    { tag: tags.quote, class: 'bpb-md-quote' },
    { tag: tags.link, class: 'bpb-md-link' },
    { tag: tags.url, class: 'bpb-md-url' },
    { tag: tags.meta, class: 'bpb-md-marker' },
    { tag: tags.processingInstruction, class: 'bpb-md-marker' },
    { tag: tags.contentSeparator, class: 'bpb-md-marker' }
]);

const literalUrlPaste = EditorView.domEventHandlers({
    paste(event, view) {
        const { state } = view;
        const { from, to, empty } = state.selection.main;
        const text = event.clipboardData?.getData('text/plain');
        if (empty || !text || !/^(?:https?:\/\/|mailto:|xmpp:|www\.)/.test(text)) return false;

        // CodeMirror's link handler also accepts selections inside inline code.
        // Keep code, HTML blocks, and selections touching HTML tags literal.
        const tree = ensureSyntaxTree(state, to, 50);
        let literal = !tree;
        tree?.iterate({
            from, to,
            enter(node) {
                if (/^(?:InlineCode|FencedCode|CodeBlock|HTMLTag|HTMLBlock)$/.test(node.name)) literal = true;
                return !literal;
            },
        });
        if (!literal) return false;
        view.dispatch({ ...state.replaceSelection(text), userEvent: 'input.paste', scrollIntoView: true });
        return true;
    },
});

interface MarkdownEditorOptions { parent: HTMLElement; placeholder: string; ariaLabel: string; onDocChanged: () => void; instagram?: boolean }

export const createMarkdownEditor = ({ parent, placeholder: placeholderText, ariaLabel, onDocChanged, instagram = false }: MarkdownEditorOptions) => {
    const makeState = (doc: string) => EditorState.create({
        doc,
        extensions: [
            history(),
            EditorView.lineWrapping,
            EditorView.domEventHandlers({paste: (event,view) => {
                if (!instagram) return false;
                const source=event.clipboardData?.getData('text/plain');
                if (!/^\s*<blockquote\b/i.test(source||'')) return false;
                const url=instagramPasteUrl(source);if(!url)return false;
                const selection=view.state.selection.main, line=view.state.doc.lineAt(selection.from);
                if(line.text.trim() && !(selection.from===line.from&&selection.to===line.to))return false;
                for(let node:ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>|null=syntaxTree(view.state).resolveInner(selection.from,-1);node;node=node.parent)if(/Code/.test(node.name))return false;
                event.preventDefault();view.dispatch(view.state.replaceSelection(url));return true;
            }}),
            placeholder(placeholderText),
            // Full HTML authoring also pulls in JavaScript/CSS parsers. This
            // source pane needs GFM; report-markup owns supported HTML conversion.
            markdownLanguage,
            literalUrlPaste,
            pasteURLAsLink,
            syntaxHighlighting(mdHighlight),
            // markdownKeymap first so Enter continues lists/quotes before the
            // default newline binding sees it.
            keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap]),
            EditorView.updateListener.of(update => { if (update.docChanged) onDocChanged(); }),
            EditorView.contentAttributes.of({ 'aria-label': ariaLabel })
        ]
    });
    const view = new EditorView({ state: makeState(''), parent });
    return {
        view,
        getValue: () => view.state.doc.toString(),
        // Mode switches and draft restores replace the document wholesale; a
        // fresh state keeps the previous content out of the undo history.
        setValue: (value: string) => view.setState(makeState(value)),
        focus: () => view.focus(),
        destroy: () => view.destroy()
    };
};
