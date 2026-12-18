/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension, getWindow } from '../../../../base/browser/dom.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { emptyProgressRunner, IEditorProgressService } from '../../../../platform/progress/common/progress.js';
import { IDiffProviderFactoryService } from '../../../browser/widget/diffEditor/diffProviderFactoryService.js';
import { DiffEditorOptions, DiffEditorVariant } from '../../../browser/widget/diffEditor/diffEditorOptions.js';
import { DiffEditorWidget } from '../../../browser/widget/diffEditor/diffEditorWidget.js';
import { DiffEditorViewModel, UnchangedRegion } from '../../../browser/widget/diffEditor/diffEditorViewModel.js';
import { EditorGutter } from '../../../browser/widget/diffEditor/utils/editorGutter.js';
import { RefCounted } from '../../../browser/widget/diffEditor/utils.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { LineRange } from '../../../common/core/ranges/lineRange.js';
import { DetailedLineRangeMapping } from '../../../common/diff/rangeMapping.js';
import { instantiateTextModel } from '../../common/testTextModel.js';
import { TestDiffProviderFactoryService } from '../diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices, instantiateTestCodeEditor } from '../testCodeEditor.js';

suite('DiffEditorWidget2', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('unchanged regions', () => {
		async function withDiffEditor(
			variant: DiffEditorVariant,
			renderSideBySide: boolean,
			run: (widget: DiffEditorWidget, model: DiffEditorViewModel) => void,
		): Promise<void> {
			const services = new ServiceCollection();
			services.set(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() { }());
			services.set(IEditorProgressService, new class extends mock<IEditorProgressService>() {
				override show() { return emptyProgressRunner; }
			}());
			services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			const instantiationService = createCodeEditorServices(disposables, services);
			const container = document.createElement('div');
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			const lines = Array.from({ length: 40 }, (_, i) => `const value${i} = ${i};`);
			const original = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			lines[20] = 'const value20 = 100;';
			const modified = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			const widget = disposables.add(instantiationService.createInstance(DiffEditorWidget, container, {
				renderSideBySide,
				renderGutterMenu: false,
				useInlineViewWhenSpaceIsLimited: false,
				hideUnchangedRegions: { enabled: true, contextLineCount: 2, minimumLineCount: 4 },
			}, {
				variant,
				originalEditor: { contributions: [] },
				modifiedEditor: { contributions: [] },
			}));
			const model = disposables.add(RefCounted.create(widget.createViewModel({ original, modified })));
			widget.layout(new Dimension(800, 80));
			widget.setDiffModel(model);
			try {
				await widget.waitForDiff();
				assert.ok(model.object instanceof DiffEditorViewModel);
				run(widget, model.object);
			} finally {
				widget.setDiffModel(null);
			}
		}

		for (const renderSideBySide of [true, false]) {
			test(`compact disclosures retain keyboard focus (side by side: ${renderSideBySide})`, () => withDiffEditor('compact', renderSideBySide, (widget, model) => {
				const region = model.unchangedRegions.get()[0];
				const toggles = widget.getModifiedEditor().getDomNode()!.querySelectorAll<HTMLElement>('.disclosure-toggle');
				const toggle = toggles[0];
				const initiallyHidden = region.getHiddenModifiedRange(undefined).length;
				toggle.focus();
				toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
				const expanded = {
					hiddenLines: region.getHiddenModifiedRange(undefined).length,
					ariaExpanded: toggle.getAttribute('aria-expanded'),
					retainsFocus: document.activeElement === toggle,
					retainsControl: toggle.isConnected,
				};
				toggle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
				assert.deepStrictEqual({
					controls: toggles.length,
					expanded,
					collapsedHiddenLines: region.getHiddenModifiedRange(undefined).length,
					collapsedAriaExpanded: toggle.getAttribute('aria-expanded'),
				}, {
					controls: 2,
					expanded: { hiddenLines: 0, ariaExpanded: 'true', retainsFocus: true, retainsControl: true },
					collapsedHiddenLines: initiallyHidden,
					collapsedAriaExpanded: 'false',
				});
			}));
		}

		test('only the visible unchanged region has an expand control', () => withDiffEditor('default', true, (widget, model) => {
			const editor = widget.getModifiedEditor();
			const controls = () => editor.getDomNode()!.querySelectorAll<HTMLElement>('.diff-hidden-lines .default-control');
			editor.render(true);
			const initial = controls();

			editor.setScrollTop(1);
			editor.render(true);
			const retainedWhilePartiallyVisible = initial[0].isConnected;

			editor.setScrollTop(editor.getScrollHeight());
			editor.render(true);
			const scrolled = controls();
			const firstStillMounted = initial[0].isConnected;
			scrolled[0].click();

			assert.deepStrictEqual({
				initialCount: initial.length,
				retainedWhilePartiallyVisible,
				scrolledCount: scrolled.length,
				firstStillMounted,
				expanded: model.unchangedRegions.get().map(r => r.getHiddenModifiedRange(undefined).isEmpty),
			}, {
				initialCount: 1,
				retainedWhilePartiallyVisible: true,
				scrolledCount: 1,
				firstStillMounted: false,
				expanded: [false, true],
			});
		}));

		test('a dragged control stays mounted offscreen until mouseup', () => withDiffEditor('default', true, widget => {
			const editor = widget.getModifiedEditor();
			editor.render(true);
			const node = editor.getDomNode()!;
			const handle = node.querySelector<HTMLElement>('.diff-hidden-lines .top')!;
			const state = () => ({ mounted: handle.isConnected, dragging: node.classList.contains('draggingUnchangedRegion') });
			handle.dispatchEvent(new MouseEvent('mousedown'));
			let duringDrag;
			try {
				editor.setScrollTop(editor.getScrollHeight());
				editor.render(true);
				duringDrag = state();
			} finally {
				getWindow(node).dispatchEvent(new MouseEvent('mouseup'));
			}
			assert.deepStrictEqual({ duringDrag, afterDrag: state() }, {
				duringDrag: { mounted: true, dragging: true },
				afterDrag: { mounted: false, dragging: false },
			});
		}));
	});

	suite('width based layout', () => {
		test('commits temporary inline when smoothly enlarging from automatic inline', () => {
			const options = new DiffEditorOptions({
				renderSideBySide: true,
				renderSideBySideInlineBreakpoint: 900,
				useInlineViewWhenSpaceIsLimited: true,
			}, new TestAccessibilityService());

			options.setWidth(1000);
			const initiallySideBySide = options.renderSideBySide.get();
			options.setWidth(800, 1000);
			const inlineDuringResize = options.renderSideBySide.get();
			const temporaryInlineAfterShrinking = options.temporaryInlineMode.get();
			options.setWidth(1000, 1000);
			const restoredDuringResize = options.renderSideBySide.get();
			options.setWidth(800, 1000);
			const temporaryInlineAfterEndingNarrow = options.temporaryInlineMode.get();
			options.setWidth(1000, 800);
			const wideAfterInlineWasCommitted = options.renderSideBySide.get();
			const temporaryInlineMode = options.temporaryInlineMode.get();
			options.setWidth(800);
			const temporaryInlineAfterBecomingNarrow = options.temporaryInlineMode.get();
			options.setWidth(1000, 800);
			options.resetWidthBasedLayout();
			const wideAfterResettingAutomatic = options.renderSideBySide.get();
			options.setWidth(800);
			const automaticInlineResult = options.renderSideBySideInAutomaticMode.get();
			options.setWidth(1000);
			const automaticSideBySideResult = options.renderSideBySideInAutomaticMode.get();
			options.updateOptions({ renderSideBySide: false });
			options.updateOptions({ renderSideBySide: true });

			assert.deepStrictEqual({
				initiallySideBySide,
				inlineDuringResize,
				temporaryInlineAfterShrinking,
				restoredDuringResize,
				temporaryInlineAfterEndingNarrow,
				wideAfterInlineWasCommitted,
				temporaryInlineMode,
				temporaryInlineAfterBecomingNarrow,
				wideAfterResettingAutomatic,
				automaticInlineResult,
				automaticSideBySideResult,
				wideAfterExplicitlyRestoringAuto: options.renderSideBySide.get(),
			}, {
				initiallySideBySide: true,
				inlineDuringResize: false,
				temporaryInlineAfterShrinking: false,
				restoredDuringResize: true,
				temporaryInlineAfterEndingNarrow: false,
				wideAfterInlineWasCommitted: false,
				temporaryInlineMode: true,
				temporaryInlineAfterBecomingNarrow: false,
				wideAfterResettingAutomatic: true,
				automaticInlineResult: false,
				automaticSideBySideResult: true,
				wideAfterExplicitlyRestoringAuto: true,
			});
		});

		test('keeps auto layout after a non-resize layout change', () => {
			const options = new DiffEditorOptions({
				renderSideBySide: true,
				renderSideBySideInlineBreakpoint: 900,
				useInlineViewWhenSpaceIsLimited: true,
			}, new TestAccessibilityService());

			options.setWidth(800);
			const narrow = options.renderSideBySide.get();
			options.setWidth(1000);

			assert.deepStrictEqual({
				narrow,
				wideAfterLayoutChange: options.renderSideBySide.get(),
			}, {
				narrow: false,
				wideAfterLayoutChange: true,
			});
		});
	});

	suite('UnchangedRegion', () => {
		function serialize(regions: UnchangedRegion[]): unknown {
			return regions.map(r => `${r.originalUnchangedRange} - ${r.modifiedUnchangedRange}`);
		}

		test('Everything changed', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(1, 10), new LineRange(1, 10), [])],
				10,
				10,
				3,
				3,
			)), []);
		});

		test('Nothing changed', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[],
				10,
				10,
				3,
				3,
			)), [
				'[1,11) - [1,11)'
			]);
		});

		test('Change in the middle', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(50, 60), new LineRange(50, 60), [])],
				100,
				100,
				3,
				3,
			)), ([
				'[1,47) - [1,47)',
				'[63,101) - [63,101)'
			]));
		});

		test('Change at the end', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(99, 100), new LineRange(100, 100), [])],
				100,
				100,
				3,
				3,
			)), (['[1,96) - [1,96)']));
		});
	});

	suite('EditorGutter', () => {
		test('lays out its items as the editor scrolls without reading its height', () => {
			const instantiationService = createCodeEditorServices(disposables);
			const model = disposables.add(instantiateTextModel(instantiationService, Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n')));
			const editor = disposables.add(instantiateTestCodeEditor(instantiationService, model, { envConfig: { outerWidth: 400, outerHeight: 200 } }));
			assert.ok(editor instanceof CodeEditorWidget);
			// Reading it would force a layout on every scroll event.
			const domNode = document.createElement('div');
			let heightReads = 0;
			Object.defineProperty(domNode, 'clientHeight', { get: () => { heightReads++; return 200; } });
			let layouts = 0;
			disposables.add(new EditorGutter(editor, domNode, {
				getIntersectingGutterItems: () => [{ id: 'all', range: new LineRange(1, 301) }],
				createView: () => ({ layout: () => { layouts++; }, dispose: () => { } }),
			}));

			heightReads = 0;
			layouts = 0;
			for (let i = 1; i <= 10; i++) {
				editor.setScrollTop(i * 40);
			}
			assert.deepStrictEqual({ layouts, heightReads }, { layouts: 10, heightReads: 0 });
		});
	});
});
