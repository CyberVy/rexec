/* eslint-disable */
import path from "path"

const jsxTextIndentRule = {
    meta: {
        type: "layout",
        docs: {
            description: "Enforce indentation for multiline JSX text nodes"
        },
        fixable: "whitespace",
        schema: [
            {
                type: "integer",
                minimum: 0
            }
        ],
        messages: {
            wrongIndent: "Expected JSX text indentation of {{expected}} spaces but found {{actual}}."
        }
    },
    create(context) {
        const sourceCode = context.sourceCode
        const indentSize = typeof context.options[0] === "number" ? context.options[0] : 4
        const reportedLineSet = new Set()

        return {
            JSXText(node) {
                const rawText = sourceCode.getText(node)
                if (!rawText.includes("\n")) {
                    return
                }

                if (!node.parent || node.parent.type !== "JSXElement") {
                    return
                }

                const parentIndent = node.parent.openingElement.loc.start.column
                const expectedIndent = parentIndent + indentSize
                const startLine = node.loc.start.line + 1
                const endLine = node.loc.end.line

                for (let line = startLine; line <= endLine; line += 1) {
                    const fullLine = sourceCode.lines[line - 1] || ""
                    const firstNonWhitespace = fullLine.search(/\S/u)

                    if (firstNonWhitespace === -1) {
                        continue
                    }

                    const lineStartIndex = sourceCode.getIndexFromLoc({ line, column: 0 })
                    const firstTokenIndex = lineStartIndex + firstNonWhitespace
                    if (firstTokenIndex < node.range[0] || firstTokenIndex >= node.range[1]) {
                        continue
                    }

                    const reportKey = `${node.range[0]}:${line}`
                    if (reportedLineSet.has(reportKey)) {
                        continue
                    }

                    if (firstNonWhitespace !== expectedIndent) {
                        reportedLineSet.add(reportKey)
                        context.report({
                            node,
                            loc: {
                                start: { line, column: 0 },
                                end: { line, column: firstNonWhitespace }
                            },
                            messageId: "wrongIndent",
                            data: {
                                expected: expectedIndent,
                                actual: firstNonWhitespace
                            },
                            fix(fixer) {
                                return fixer.replaceTextRange(
                                    [lineStartIndex, lineStartIndex + firstNonWhitespace],
                                    " ".repeat(expectedIndent)
                                )
                            }
                        })
                    }
                }
            }
        }
    }
}

const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F000}-\u{1F0FF}\u{1F1E6}-\u{1F1FF}]/u

const noEmojisRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Enforce emoji prohibition in UI text and code"
        },
        messages: {
            noEmoji: "Do not use emojis in any UI text, icons, or code (emoji found: '{{emoji}}')."
        }
    },
    create(context) {
        function check_text(node, text) {
            if (!text || typeof text !== "string") return
            // Fast-path: Skip pure ASCII strings as emojis are in unicode high-plane
            if (/^[\x00-\x7F]*$/.test(text)) return

            const match = text.match(emojiRegex)
            if (match) {
                context.report({
                    node,
                    messageId: "noEmoji",
                    data: {
                        emoji: match[0]
                    }
                })
            }
        }

        return {
            JSXText(node) {
                check_text(node, node.value)
            },
            Literal(node) {
                if (typeof node.value === "string") {
                    check_text(node, node.value)
                }
            },
            TemplateElement(node) {
                if (node.value && typeof node.value.cooked === "string") {
                    check_text(node, node.value.cooked)
                }
            }
        }
    }
}

const layeringRestrictionsRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Enforce module dependency layering rules"
        },
        messages: {
            noComponentsToBlocks: "Layering violation: components must not depend on blocks or app.",
            noCoreInComponents: "Layering violation: components must not depend on core.",
            noDeepComponentsImport:
                "Layering violation: '{{file}}' must import from '@/components', '@/components/hooks', or '@/components/utils' instead of deep path '{{imported}}'.",
            noUiInNonUi:
                "Layering violation: Non-UI file '{{file}}' must not import UI-related directory '{{imported}}'.",
            noCoreInInfra: "Layering violation: infra must not depend on core.",
            noNodeBuiltinInUniversal:
                "Layering violation: universal module '{{file}}' must not import Node.js built-in '{{imported}}'.",
            noForbiddenLayerImport: "Layering violation: '{{file}}' must not import from '{{imported}}'."
        }
    },
    create(context) {
        const filename = context.filename || (context.getFilename && context.getFilename()) || ""
        const relativeFile = path.relative(process.cwd(), filename).replace(/\\/g, "/")

        const UI_DIRS = ["frontend/app", "frontend/blocks", "frontend/components"]

        function is_in_directory(file, directory) {
            return file === directory || file.startsWith(`${directory}/`)
        }

        const isUiFile = UI_DIRS.some((dir) => is_in_directory(relativeFile, dir))

        function get_resolved_import(importPath) {
            if (importPath.startsWith("@caller/")) {
                return importPath.replace("@caller/", "caller/")
            }
            if (importPath.startsWith("@core/")) {
                return importPath.replace("@core/", "core/")
            }
            if (importPath.startsWith("@adapters/")) {
                return importPath.replace("@adapters/", "adapters/")
            }
            if (importPath.startsWith("@agent/")) {
                return importPath.replace("@agent/", "agent/")
            }
            if (importPath.startsWith("@/")) {
                return importPath.replace("@/", "frontend/")
            }
            if (importPath.startsWith(".") || importPath.startsWith("/")) {
                const dirname = path.dirname(filename)
                const absolutePath = path.resolve(dirname, importPath)
                return path.relative(process.cwd(), absolutePath).replace(/\\/g, "/")
            }
            return importPath
        }

        function get_static_import_path(source) {
            if (!source) return null
            if (source.type === "Literal" && typeof source.value === "string") {
                return source.value
            }
            if (source.type === "TemplateLiteral" && source.expressions.length === 0 && source.quasis.length === 1) {
                return source.quasis[0].value.cooked ?? source.quasis[0].value.raw
            }
            return null
        }

        function check_import(node, importSource) {
            if (!importSource || typeof importSource !== "string") return

            // 0a. Universal layers (core/, caller/sdk/) must NEVER import Node.js built-ins
            if (
                importSource.startsWith("node:") &&
                (is_in_directory(relativeFile, "core") || is_in_directory(relativeFile, "caller/sdk"))
            ) {
                context.report({
                    node,
                    messageId: "noNodeBuiltinInUniversal",
                    data: {
                        file: relativeFile,
                        imported: importSource
                    }
                })
                return
            }

            // Skip 3rd party libraries directly
            if (
                !importSource.startsWith(".") &&
                !importSource.startsWith("/") &&
                !importSource.startsWith("@/") &&
                !importSource.startsWith("@core/") &&
                !importSource.startsWith("@adapters/") &&
                !importSource.startsWith("@agent/") &&
                !importSource.startsWith("@caller/")
            ) {
                return
            }

            const resolved = get_resolved_import(importSource)

            const report_forbidden = () => {
                context.report({
                    node,
                    messageId: "noForbiddenLayerImport",
                    data: {
                        file: relativeFile,
                        imported: importSource
                    }
                })
            }

            // 0b. Top-level runtime & shared layer isolation
            if (is_in_directory(relativeFile, "core")) {
                if (
                    is_in_directory(resolved, "adapters") ||
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "caller") ||
                    is_in_directory(resolved, "frontend") ||
                    is_in_directory(resolved, "extensions")
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "adapters")) {
                if (
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "caller") ||
                    is_in_directory(resolved, "frontend") ||
                    is_in_directory(resolved, "extensions")
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "server")) {
                if (
                    is_in_directory(resolved, "adapters/nodejs") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "caller") ||
                    is_in_directory(resolved, "frontend")
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "agent")) {
                if (
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "caller") ||
                    is_in_directory(resolved, "frontend")
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "caller")) {
                if (
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "frontend")
                ) {
                    report_forbidden()
                }
                if (
                    is_in_directory(relativeFile, "caller/sdk") &&
                    (is_in_directory(resolved, "adapters/nodejs") || is_in_directory(resolved, "caller/cli"))
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "frontend")) {
                if (
                    is_in_directory(resolved, "adapters/nodejs") ||
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "caller/cli")
                ) {
                    report_forbidden()
                }
            } else if (is_in_directory(relativeFile, "extensions")) {
                if (
                    is_in_directory(resolved, "server") ||
                    is_in_directory(resolved, "agent") ||
                    is_in_directory(resolved, "frontend") ||
                    is_in_directory(resolved, "caller/cli")
                ) {
                    report_forbidden()
                }
            }

            // 1. Non-UI files must NEVER import modules from UI-related directories
            if (!isUiFile) {
                const matchedUi = UI_DIRS.find((dir) => is_in_directory(resolved, dir))
                if (matchedUi) {
                    context.report({
                        node,
                        messageId: "noUiInNonUi",
                        data: {
                            file: relativeFile,
                            imported: `${matchedUi}/`
                        }
                    })
                }
            }

            // 2. frontend/components/ must not depend on frontend/blocks/ or frontend/app/
            if (is_in_directory(relativeFile, "frontend/components")) {
                if (is_in_directory(resolved, "frontend/blocks") || is_in_directory(resolved, "frontend/app")) {
                    context.report({
                        node,
                        messageId: "noComponentsToBlocks"
                    })
                }
                if (is_in_directory(resolved, "frontend/core")) {
                    context.report({
                        node,
                        messageId: "noCoreInComponents"
                    })
                }
            } else if (is_in_directory(resolved, "frontend/components")) {
                const ALLOWED_COMPONENT_ENTRIES = new Set([
                    "frontend/components",
                    "frontend/components/index",
                    "frontend/components/index.ts",
                    "frontend/components/hooks",
                    "frontend/components/hooks.tsx",
                    "frontend/components/utils",
                    "frontend/components/utils.ts"
                ])
                if (!ALLOWED_COMPONENT_ENTRIES.has(resolved)) {
                    context.report({
                        node,
                        messageId: "noDeepComponentsImport",
                        data: {
                            file: relativeFile,
                            imported: importSource
                        }
                    })
                }
            }

            // 3. frontend/infra/ must not depend on frontend/core/
            if (is_in_directory(relativeFile, "frontend/infra")) {
                if (is_in_directory(resolved, "frontend/core")) {
                    context.report({
                        node,
                        messageId: "noCoreInInfra"
                    })
                }
            }
        }

        return {
            ImportDeclaration(node) {
                if (node.source) {
                    check_import(node, node.source.value)
                }
            },
            ImportExpression(node) {
                check_import(node, get_static_import_path(node.source))
            },
            TSImportType(node) {
                check_import(node, get_static_import_path(node.source))
            },
            ExportNamedDeclaration(node) {
                if (node.source) {
                    check_import(node, node.source.value)
                }
            },
            ExportAllDeclaration(node) {
                if (node.source) {
                    check_import(node, node.source.value)
                }
            }
        }
    }
}

const is_pascal_case = (str) => /^[A-Z][a-zA-Z0-9]*$/.test(str)
const is_camel_case = (str) => /^[a-z][a-zA-Z0-9]*$/.test(str)
const is_snake_case = (str) => /^_?[a-z0-9]+(_[a-z0-9]+)*_?$/.test(str)
const IGNORED_NAMES = new Set(["default", "React", "JSX", "HTML", "URL", "JSON", "UI"])

const namingConventionsRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Enforce naming conventions from AGENTS.md"
        },
        messages: {
            invalidHook: "React hook '{{name}}' must be camelCase.",
            invalidType: "Type/Interface/Class/Enum '{{name}}' must be PascalCase.",
            invalidFunc: "Function/Method '{{name}}' must be snake_case (except React components/hooks).",
            invalidVar:
                "Variable '{{name}}' must be snake_case or SCREAMING_SNAKE_CASE (except PascalCase React components/Context/Refs)."
        }
    },
    create(context) {
        return {
            TSTypeAliasDeclaration(node) {
                if (!node.id || !node.id.name) return
                const name = node.id.name
                if (!is_pascal_case(name)) {
                    context.report({ node: node.id, messageId: "invalidType", data: { name } })
                }
            },
            TSInterfaceDeclaration(node) {
                if (!node.id || !node.id.name) return
                const name = node.id.name
                if (!is_pascal_case(name)) {
                    context.report({ node: node.id, messageId: "invalidType", data: { name } })
                }
            },
            ClassDeclaration(node) {
                if (node.id && node.id.name) {
                    const name = node.id.name
                    if (!is_pascal_case(name)) {
                        context.report({ node: node.id, messageId: "invalidType", data: { name } })
                    }
                }
            },
            TSEnumDeclaration(node) {
                if (!node.id || !node.id.name) return
                const name = node.id.name
                if (!is_pascal_case(name)) {
                    context.report({ node: node.id, messageId: "invalidType", data: { name } })
                }
            },
            FunctionDeclaration(node) {
                if (!node.id || !node.id.name) return
                const name = node.id.name
                if (IGNORED_NAMES.has(name)) return

                if (/^use[A-Z]/.test(name)) {
                    if (!is_camel_case(name)) {
                        context.report({ node: node.id, messageId: "invalidHook", data: { name } })
                    }
                } else if (is_pascal_case(name)) {
                    // React Component, allowed
                } else {
                    if (!is_snake_case(name)) {
                        context.report({ node: node.id, messageId: "invalidFunc", data: { name } })
                    }
                }
            },
            VariableDeclarator(node) {
                if (!node.id || node.id.type !== "Identifier") return
                const name = node.id.name
                if (IGNORED_NAMES.has(name)) return

                if (/^use[A-Z]/.test(name)) {
                    if (!is_camel_case(name)) {
                        context.report({ node: node.id, messageId: "invalidHook", data: { name } })
                    }
                } else if (
                    node.init &&
                    (node.init.type === "ArrowFunctionExpression" || node.init.type === "FunctionExpression")
                ) {
                    if (is_pascal_case(name)) {
                        // React Component, allowed
                    } else if (!is_snake_case(name)) {
                        context.report({ node: node.id, messageId: "invalidFunc", data: { name } })
                    }
                }
            }
        }
    }
}

const noSyncSetStateInEffectRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Disallow synchronous setState calls inside useEffect with non-empty dependencies"
        },
        messages: {
            syncSetState:
                "Do not call setState ('{{name}}') synchronously inside a useEffect with dependencies. Move this state synchronization logic to the render phase or trigger it via event handlers."
        }
    },
    create(context) {
        return {
            CallExpression(node) {
                if (!node.callee || node.callee.type !== "Identifier" || node.callee.name !== "useEffect") {
                    return
                }

                const deps = node.arguments && node.arguments[1]
                if (!deps || deps.type !== "ArrayExpression" || !deps.elements || deps.elements.length === 0) {
                    return
                }

                const effectCallback = node.arguments[0]
                if (
                    !effectCallback ||
                    (effectCallback.type !== "ArrowFunctionExpression" && effectCallback.type !== "FunctionExpression")
                ) {
                    return
                }

                function check_block(blockNode) {
                    if (!blockNode) return
                    const statements = blockNode.type === "BlockStatement" ? blockNode.body : [blockNode]
                    if (!statements) return

                    for (const stmt of statements) {
                        if (!stmt) continue
                        if (stmt.type === "ExpressionStatement") {
                            const expr = stmt.expression
                            if (expr && expr.type === "CallExpression") {
                                check_call(expr)
                            }
                        } else if (stmt.type === "IfStatement") {
                            check_block(stmt.consequent)
                            check_block(stmt.alternate)
                        } else if (
                            stmt.type === "ForStatement" ||
                            stmt.type === "ForInStatement" ||
                            stmt.type === "ForOfStatement" ||
                            stmt.type === "WhileStatement" ||
                            stmt.type === "DoWhileStatement"
                        ) {
                            check_block(stmt.body)
                        } else if (stmt.type === "SwitchStatement") {
                            if (stmt.cases) {
                                for (const caseNode of stmt.cases) {
                                    if (caseNode.consequent) {
                                        for (const subStmt of caseNode.consequent) {
                                            check_block(subStmt)
                                        }
                                    }
                                }
                            }
                        } else if (stmt.type === "BlockStatement") {
                            check_block(stmt)
                        }
                    }
                }

                function check_call(callNode) {
                    if (callNode.callee && callNode.callee.type === "Identifier") {
                        const name = callNode.callee.name
                        if (/^set[A-Z_]/u.test(name)) {
                            context.report({
                                node: callNode,
                                messageId: "syncSetState",
                                data: { name }
                            })
                        }
                    }
                }

                if (effectCallback.body) {
                    if (effectCallback.body.type === "BlockStatement") {
                        check_block(effectCallback.body)
                    } else if (effectCallback.body.type === "CallExpression") {
                        check_call(effectCallback.body)
                    }
                }
            }
        }
    }
}

const noEffectsInBlocksRule = {
    meta: {
        type: "problem",
        docs: {
            description: "Disallow useEffect and useLayoutEffect in 'frontend/blocks/'"
        },
        messages: {
            noEffectInBlocks:
                "Zero-Effect violation: '{{name}}' is prohibited in 'frontend/blocks/'. Blocks must be zero-effect: derive state in render, handle events in callbacks, coordinate state via Controllers (useSyncExternalStore), or use Callback Refs / components in 'frontend/components/' for DOM interactions."
        }
    },
    create(context) {
        const filename = context.filename || (context.getFilename && context.getFilename()) || ""
        const relativeFile = path.relative(process.cwd(), filename).replace(/\\/g, "/")

        const in_blocks = relativeFile.startsWith("frontend/blocks/") || relativeFile === "frontend/blocks"
        if (!in_blocks) {
            return {}
        }

        const EFFECT_NAMES = new Set(["useEffect", "useLayoutEffect"])

        return {
            ImportDeclaration(node) {
                if (node.specifiers) {
                    for (const spec of node.specifiers) {
                        if (spec.type === "ImportSpecifier" && spec.imported && EFFECT_NAMES.has(spec.imported.name)) {
                            context.report({
                                node: spec,
                                messageId: "noEffectInBlocks",
                                data: { name: spec.imported.name }
                            })
                        }
                    }
                }
            },
            CallExpression(node) {
                if (!node.callee) return
                if (node.callee.type === "Identifier" && EFFECT_NAMES.has(node.callee.name)) {
                    context.report({
                        node,
                        messageId: "noEffectInBlocks",
                        data: { name: node.callee.name }
                    })
                } else if (
                    node.callee.type === "MemberExpression" &&
                    node.callee.property &&
                    node.callee.property.type === "Identifier" &&
                    EFFECT_NAMES.has(node.callee.property.name)
                ) {
                    context.report({
                        node,
                        messageId: "noEffectInBlocks",
                        data: { name: node.callee.property.name }
                    })
                }
            }
        }
    }
}

const COLOR_FUNCTION_REGEX = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i
const HEX_COLOR_REGEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b/i
const PALETTE_CLASS_REGEX =
    /(?:^|[\s:!])-?(?:bg|text|border|border-[xytblrse]|fill|stroke|ring|ring-offset|outline|shadow|divide|accent|caret|decoration|placeholder|from|via|to)-(?:white|black|(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe)(?:-\d{2,3})?)(?:\/\d+)?(?=$|[\s:])/

const noRawColorsRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Enforce semantic color tokens in TSX instead of raw colors"
        },
        messages: {
            noRawColor:
                "Do not write raw colors ({{found}}). Use semantic tokens from frontend/components/styles/tokens.css (e.g. bg-ui-fill-subtle, text-ui-accent) or the decorative palette (e.g. text-decorative-green-700)."
        }
    },
    create(context) {
        const filename = context.filename ?? ""
        if (!filename.endsWith(".tsx")) return {}

        function check_text(node, text) {
            if (!text || typeof text !== "string") return
            const match =
                text.match(COLOR_FUNCTION_REGEX) ?? text.match(HEX_COLOR_REGEX) ?? text.match(PALETTE_CLASS_REGEX)
            if (match) {
                context.report({ node, messageId: "noRawColor", data: { found: match[0].trim() } })
            }
        }

        return {
            Literal(node) {
                if (typeof node.value === "string") check_text(node, node.value)
            },
            TemplateElement(node) {
                if (node.value && typeof node.value.cooked === "string") check_text(node, node.value.cooked)
            }
        }
    }
}

const noWildcardExportsRule = {
    meta: {
        type: "suggestion",
        docs: {
            description: "Disallow wildcard re-exports (`export *`) in favor of explicit named exports"
        },
        messages: {
            noWildcardExport:
                "Do not use wildcard re-export (`export *` from '{{source}}'). Use explicit named exports (`export { ... }` / `export type { ... }`) instead."
        }
    },
    create(context) {
        return {
            ExportAllDeclaration(node) {
                context.report({
                    node,
                    messageId: "noWildcardExport",
                    data: {
                        source: node.source ? node.source.value : ""
                    }
                })
            }
        }
    }
}

const plugin = {
    meta: {
        name: "local"
    },
    rules: {
        "jsx-text-indent": jsxTextIndentRule,
        "no-emojis": noEmojisRule,
        "layering-restrictions": layeringRestrictionsRule,
        "naming-conventions": namingConventionsRule,
        "no-sync-set-state-in-effect": noSyncSetStateInEffectRule,
        "no-effects-in-blocks": noEffectsInBlocksRule,
        "no-raw-colors": noRawColorsRule,
        "no-wildcard-exports": noWildcardExportsRule
    }
}

export default plugin
