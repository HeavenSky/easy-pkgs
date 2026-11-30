"use strict";

module.exports = function (css, tabSize) {
	var TokenType = require("../token-types");
	var lexer = require("../tokenizer");
	var uri = require("../uri");

	let tokens = [];
	let urlDepth = 0;
	let urlQuoted = false;
	let c; // Current character
	let cn; // Next character
	let pos = 0;
	var pushToken = lexer.createTokenWriter(tokens, tabSize);

	var Punctuation = {
		" ": TokenType.Space,
		"\n": TokenType.Newline,
		"\r": TokenType.Newline,
		"\f": TokenType.Newline,
		"\t": TokenType.Tab,
		"!": TokenType.ExclamationMark,
		'"': TokenType.QuotationMark,
		"#": TokenType.NumberSign,
		$: TokenType.DollarSign,
		"%": TokenType.PercentSign,
		"&": TokenType.Ampersand,
		"'": TokenType.Apostrophe,
		"(": TokenType.LeftParenthesis,
		")": TokenType.RightParenthesis,
		"*": TokenType.Asterisk,
		"+": TokenType.PlusSign,
		",": TokenType.Comma,
		"-": TokenType.HyphenMinus,
		".": TokenType.FullStop,
		"/": TokenType.Solidus,
		":": TokenType.Colon,
		";": TokenType.Semicolon,
		"<": TokenType.LessThanSign,
		"=": TokenType.EqualsSign,
		"==": TokenType.EqualitySign,
		"!=": TokenType.InequalitySign,
		">": TokenType.GreaterThanSign,
		"?": TokenType.QuestionMark,
		"@": TokenType.CommercialAt,
		"[": TokenType.LeftSquareBracket,
		"]": TokenType.RightSquareBracket,
		"^": TokenType.CircumflexAccent,
		_: TokenType.LowLine,
		"{": TokenType.LeftCurlyBracket,
		"|": TokenType.VerticalLine,
		"}": TokenType.RightCurlyBracket,
		"~": TokenType.Tilde,
		"`": TokenType.Backtick,
	};

	/**
	 * Parse spaces
	 * @param {string} css Unparsed part of CSS string
	 */
	function parseSpaces(css) {
		var start = pos;

		// Read the string until we meet a non-space character:
		for (; pos < css.length; pos++) {
			if (css.charAt(pos) !== " ") break;
		}

		// Add a substring containing only spaces to tokens:
		pushToken(TokenType.Space, css.substring(start, pos--));
	}

	/**
	 * Parse a string within quotes
	 * @param {string} css Unparsed part of CSS string
	 * @param {string} q Quote (either `'` or `"`)
	 */
	function parseString(css, q) {
		var start = pos;

		// Read the string until we meet a matching quote:
		for (pos++; pos < css.length; pos++) {
			// Skip escaped quotes:
			if (css.charAt(pos) === "\\") pos++;
			else if (css.charAt(pos) === q) break;
			// Skip interpolation, it may contain quotes: `"a #{"b"}"`.
			else if (css.charAt(pos) === "#" && css.charAt(pos + 1) === "{") {
				const end = findInterpolationEnd(css, pos + 2);
				if (end !== -1) pos = end;
			}
		}

		// Add the string (including quotes) to tokens:
		let type = q === '"' ? TokenType.StringDQ : TokenType.StringSQ;
		pushToken(type, css.substring(start, pos + 1));
	}

	/**
	 * Find closing `}` of an interpolation, skipping nested strings, braces
	 * and comments that may contain `}`
	 * @param {string} css Unparsed part of CSS string
	 * @param {number} i Index right after `#{`
	 * @returns {number} Index of closing `}` or -1
	 */
	function findInterpolationEnd(css, i) {
		let depth = 1;
		let quote = null;

		for (; i < css.length; i++) {
			const c = css.charAt(i);
			if (c === "\\") i++;
			else if (quote) {
				if (c === quote) quote = null;
			} else if (c === '"' || c === "'") quote = c;
			else if (c === "/" && css.charAt(i + 1) === "*") {
				const close = css.indexOf("*/", i + 2);
				if (close === -1) return -1;
				i = close + 1;
			} else if (c === "{") depth++;
			else if (c === "}" && --depth === 0) return i;
		}

		return -1;
	}

	/**
	 * Parse numbers
	 * @param {string} css Unparsed part of CSS string
	 */
	function parseDecimalNumber(css) {
		var start = pos;

		// Read the string until we meet a character that's not a digit:
		for (; pos < css.length; pos++) {
			if (!lexer.isDecimalDigit(css.charAt(pos))) break;
		}

		// Exponent (`12e2`, `1E-3`):
		var e = css.charAt(pos);
		var sign = css.charAt(pos + 1) === "+" || css.charAt(pos + 1) === "-" ? 1 : 0;
		if ((e === "e" || e === "E") && lexer.isDecimalDigit(css.charAt(pos + 1 + sign))) {
			for (pos += 1 + sign; pos < css.length; pos++) {
				if (!lexer.isDecimalDigit(css.charAt(pos))) break;
			}
		}

		// Add the number to tokens:
		pushToken(TokenType.DecimalNumber, css.substring(start, pos--));
	}

	/**
	 * Parse identifier
	 * @param {string} css Unparsed part of CSS string
	 */
	function parseIdentifier(css) {
		var start = pos;

		// Skip all opening slashes:
		while (css.charAt(pos) === "/") pos++;

		// Read the string until we meet a punctuation mark:
		for (; pos < css.length; pos++) {
			// Skip all '\':
			if (css.charAt(pos) === "\\") pos = lexer.skipEscape(css, pos);
			else if (css.charAt(pos) in Punctuation) break;
		}

		var ident = css.substring(start, pos--);
		pushToken(TokenType.Identifier, ident);

		// Enter url mode if parsed substring is `url`:
		// Enter url mode for `url-prefix(` and `domain(` too (`@-moz-document`):
		var tl = tokens.length - 1;
		var isUrl = uri.isUrlStart(css, start, ident, true);
		if (
			!urlDepth &&
			css.charAt(pos + 1) === "(" &&
			(isUrl ||
				ident === "domain" ||
				(ident === "prefix" &&
					tl > 1 &&
					tokens[tl - 1].value === "-" &&
					tokens[tl - 2].value === "url"))
		) {
			urlDepth = 1;
			urlQuoted = !isUrl || uri.isQuoted(css, pos + 2);
			pushToken(TokenType.LeftParenthesis, "(");
			pos++;
		}
	}

	/**
	 * Parse equality sign
	 */
	function parseEquality() {
		pushToken(TokenType.EqualitySign, "==");
		pos++;
	}

	/**
	 * Parse inequality sign
	 */
	function parseInequality() {
		pushToken(TokenType.InequalitySign, "!=");
		pos++;
	}

	/**
	 * Parse a multiline comment
	 * @param {string} css Unparsed part of CSS string
	 */
	function parseMLComment(css) {
		var start = pos;

		// Read the string until we meet `*/`.
		// Since we already know first 2 characters (`/*`), start reading
		// from `pos + 2`:
		for (pos += 2; pos < css.length; pos++) {
			if (css.charAt(pos) === "*" && css.charAt(pos + 1) === "/") {
				pos++;
				break;
			}
		}

		// Add full comment (including `/*` and `*/`) to the list of tokens:
		var comment = css.substring(start, pos + 1);
		pushToken(TokenType.CommentML, comment);
	}

	/**
	 * Parse a single line comment
	 * @param {string} css Unparsed part of CSS string
	 */
	function parseSLComment(css) {
		var start = pos;

		// Read the string until we meet line break.
		// Since we already know first 2 characters (`//`), start reading
		// from `pos + 2`:
		for (pos += 2; pos < css.length; pos++) {
			if (lexer.newlineLength(css, pos)) {
				break;
			}
		}

		// Add comment (including `//` and line break) to the list of tokens:
		pushToken(TokenType.CommentSL, css.substring(start, pos--));
	}

	/**
	 * Convert a CSS string to a list of tokens
	 * @param {string} css CSS string
	 * @returns {Array} List of tokens
	 * @private
	 */
	function getTokens(css) {
		// Parse string, character by character:
		for (pos = 0; pos < css.length; pos++) {
			c = css.charAt(pos);
			cn = css.charAt(pos + 1);

			// If we meet `/*`, it's a start of a multiline comment.
			// Parse following characters as a multiline comment:
			if ((!urlDepth || urlQuoted) && c === "/" && cn === "*") {
				parseMLComment(css);
			}

			// If we meet `//` and it is not a part of url:
			else if (!urlDepth && c === "/" && cn === "/") {
				// If we're currently inside a block, treat `//` as a start
				// of identifier. Else treat `//` as a start of a single-line
				// comment:
				parseSLComment(css);
			}

			// If current character is a double or single quote, it's a start
			// of a string:
			else if (c === '"' || c === "'") {
				parseString(css, c);
			}

			// If current character is a space:
			else if (c === " ") {
				parseSpaces(css);
			}

			// If current character is `=`, it must be combined with next `=`
			else if (c === "=" && cn === "=") {
				parseEquality(css);
			}

			// If we meet `!=`, this must be inequality
			else if (c === "!" && cn === "=") {
				parseInequality(css);
			}

			// If current character is a punctuation mark:
			else if (c in Punctuation) {
				var newline = lexer.newlineLength(css, pos);
				if (newline) {
					pushToken(TokenType.Newline, css.substr(pos, newline));
					pos += newline - 1;
				} else {
					pushToken(Punctuation[c], c);
					if (urlDepth && c === "(") urlDepth++;
					else if (urlDepth && c === ")") urlDepth--;
				}
			}

			// If current character is a decimal digit:
			else if (lexer.isDecimalDigit(c)) {
				parseDecimalNumber(css);
			}

			// If current character is anything else:
			else {
				parseIdentifier(css);
			}
		}

		return tokens;
	}

	return getTokens(css);
};
