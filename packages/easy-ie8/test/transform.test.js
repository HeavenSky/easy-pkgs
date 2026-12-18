// 验证生成文本和导出语义, 只运行本文件中手写的测试脚本.
"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const { parse } = require("acorn");
const { isReserved, transform } = require("easy-ie8");

const both = { moduleMarker: true, snapshot: true };
const marker = 'Object.defineProperty(exports, "__esModule", {value:true});';
const getter =
	'Object.defineProperty(exports, "item", {enumerable:true,get:function(){return dep.default}});';

function run(source, context = {}) {
	return runInNewContext(
		'Object.defineProperty = function(){throw Error("IE8: descriptor")};\n' + source,
		context,
		{ timeout: 1000 }
	);
}

test("保留字、尾逗号和注释只改语法, 计算属性和数组空位保持原义", () => {
	const input =
		"var o={default:1, boolean:2, true:3,};\n" +
		"var v=[o./* key */default,o.boolean,o.true,,4,];\n" +
		'v.join(",") + o["boolean"]; // o.default';
	const code = transform(input);
	assert.match(code, /\/\* key \*\//);
	assert.ok(code.endsWith("// o.default"));
	assert.equal(run(code), "1,2,3,,42");
	assert.equal(transform(code), code);
	parse(code, { ecmaVersion: 3, allowReserved: "never" });
	const untouched = '/* LICENSE */\r\nvar k="default"; var x=obj[k]; /obj.default/.test(k);\r\n';
	assert.equal(transform(untouched), untouched);
});

test("局部保留字重命名不捕获同名变量, 不能安全重命名时报告位置", () => {
	const input = "var _ie8_float=7; (function float(int){return int?float(0):_ie8_float})(1);";
	assert.equal(run(transform(input)), 7);
	assert.throws(() => transform("var float=2;", { filename: "binding.js" }), /binding.js:1:5/);
	assert.throws(() => transform('function f(int){return eval("int")}'), /不能安全重命名/);
});

test("两个语义开关互相独立, 默认拒绝; 显式转换后无需普通对象上的 defineProperty", () => {
	assert.throws(() => transform(marker, { snapshot: true }), /--module-marker/);
	assert.throws(() => transform(getter, { moduleMarker: true }), /--snapshot/);
	assert.throws(() => run(marker, { exports: {} }), /IE8: descriptor/);
	const source =
		"var exports={},dep={default:7};" +
		marker +
		getter +
		'exports.default=9;dep.default=8;[exports.__esModule,exports.default,exports.item].join(",");';
	const code = transform(source, both);
	assert.equal(run(code), "true,9,7");
	assert.equal(transform(code), code);
});

test("支持模块工厂短参数、逗号序列、module.exports、静态下标和两种描述符顺序", () => {
	const factory =
		'(function(e,t,n){Object.defineProperty(t,"__esModule",{value:!0}),' +
		't.default=3,Object.defineProperty(t,"a-b",{get:function(){return n["v"]},enumerable:!0})})';
	const src = "var result={};" + factory + '(0,result,{v:5});result.default+result["a-b"];';
	assert.equal(run(transform(src, both)), 8);
	assert.match(
		transform(marker.replace("exports", "module.exports"), both),
		/module\.exports\["__esModule"\]/
	);
	const reexport =
		"(function(e,t,n){t.__esModule=!0;" +
		'Object.defineProperty(t,"k",{enumerable:!0,get:function(){return n.value}});})';
	assert.doesNotMatch(transform(reexport, { snapshot: true }), /defineProperty/);
});

test("动态 getter、表达式、被使用的返回值等不能静默改写", () => {
	for (const s of [
		"Object.defineProperty(exports,name,{enumerable:true,get:getter});",
		getter.replace("dep.default", "dep.a+1"),
		getter.replace("dep.default", "dep[k]"),
		getter.replace("dep.default", "compute()"),
		getter.replace("dep.default", "exports.item"),
		getter.replace("item", "__proto__"),
		marker.replace("defineProperty(", "defineProperty.call(sideEffect(),"),
		"with (another) {" + marker + "}",
		"function init(exports){exports = document.body;" + marker + "}",
		"var x=" + marker,
		marker.replace("true", "false"),
		"Object.defineProperties(exports, descriptors);",
	]) {
		assert.throws(() => transform("\n" + s, { ...both, filename: "mod.js" }), /mod.js:2:\d+:/);
	}
});

test("不篡改 DOM、原型、作用域内同名 Object 和无关对象的属性定义", () => {
	const source =
		'Object.defineProperty(input,"value",desc);' +
		'Object.defineProperty(Foo.prototype,"x",{value:true});' +
		"(function(Object){" +
		marker +
		"})(custom);";
	const warnings = [];
	assert.equal(transform(source, { ...both, onWarning: w => warnings.push(w) }), source);
	assert.equal(warnings.length, 2);
});

test("拒绝非 ES5 输入、ES3 访问器、末尾空位、不可处理的裸标识符", () => {
	for (const source of [
		"var f = () => 1;",
		"var o={get a(){return 1}};",
		"var a=[1,,];",
		"use(float);",
	]) {
		assert.throws(() => transform(source), /<input>:1:\d+:/);
	}
	assert.throws(() => transform(marker, { moduleMarker: "false" }), /布尔值/);
});

test("兼容 es3ify 的键、点访问、尾逗号、注释与嵌套用法, 覆盖 59 个 ES3 保留字", () => {
	const cases = [
		["x={other:1,static:2,null:3};", 'x={other:1,"static":2,"null":3};'],
		["x.normal++; x.static++;", 'x.normal++; x["static"]++;'],
		["[1,2,3,]", "[1,2,3]"],
		['["1,2,3,"]', '["1,2,3,"]'],
		["[1,2/*a*/,//b\n]", "[1,2/*a*///b\n]"],
		["({x:1,y:2,})", "({x:1,y:2})"],
		["({x:2,for:[1,,3,],}\n.class)", '({x:2,"for":[1,,3]}\n["class"])'],
	];
	const words = (
		"abstract boolean byte char class double enum export extends final float goto " +
		"implements import int interface long native package private protected public short static " +
		"super synchronized throws transient volatile break case catch const continue debugger default " +
		"delete do else finally for function if in instanceof new return switch this throw try typeof " +
		"var void while with null true false"
	).split(" ");
	assert.equal(new Set(words).size, 59);
	for (const key of ["constructor", "normal", "__proto__"]) assert.equal(isReserved(key), false);
	for (const word of words) {
		assert.equal(isReserved(word), true);
		cases.push(
			["x." + word, 'x["' + word + '"]'],
			["({" + word + ":0})", '({"' + word + '":0})']
		);
	}
	for (const [input, expected] of cases) {
		assert.equal(transform(input), expected);
		assert.equal(transform(expected), expected);
	}
});

test("兼容 export-from-ie8 的具名 getter, 处理模块和 defineProperty 的连续别名", () => {
	const named =
		'Object.defineProperty(exports,"foo",{enumerable:true,get:function get(){return _baz.foo;}});';
	assert.equal(
		run(transform(named + "exports.foo;", both), { exports: {}, _baz: { foo: 9 } }),
		9
	);
	for (const [prefix, target, method] of [
		["var exports=module.exports;", "exports", "Object.defineProperty"],
		['var e=module["exports"],f=e;', "f", "Object.defineProperty"],
		["var define=Object.defineProperty;", "module.exports", "define"],
		["var d, target; d=Object.defineProperty; target=module.exports;", "target", "d"],
		['var O=Object,set=O["defineProperty"],def=set;', "module.exports", "def"],
	]) {
		const src =
			prefix + getter.replace("exports", target).replace("Object.defineProperty", method);
		assert.throws(() => transform(src), /--snapshot/);
		const code = transform(src, { snapshot: true });
		const ctx = { module: { exports: {} }, dep: { default: 7 } };
		run(code, ctx);
		assert.equal(ctx.module.exports.item, 7);
		assert.equal(transform(code), code);
	}
});

test("根据实参区分模块、DOM 和混用的形参, 压缩后的参数不必名为 exports", () => {
	const body = getter.replace("exports", "t");
	for (const js of [
		"(function(e,t,n){" + body + "})(m,m.exports,r);",
		"function f(t){" + body + "}f(module.exports);",
		"function f(t){" + body + "}f.call(null,module.exports);",
		"(function(t){" + body + "}).apply(null,[module.exports]);",
		"var f=function(t){" + body + "}; f(module.exports);",
	]) {
		assert.throws(() => transform(js), /--snapshot/);
		const mod = { exports: {} };
		run(transform(js, both), { m: mod, module: mod, r: null, dep: { default: 5 } });
		assert.equal(mod.exports.item, 5);
	}
	for (const js of [
		"function fill(exports){" + getter + "}fill(document.body);",
		"(function(exports){" + getter + '})(document.createElement("input"));',
		getter.replace("exports", "document.exports"),
		"function fill(x){x.tag=1;" + marker.replace("exports", "x") + "}fill(document.body);",
	])
		assert.equal(transform(js, both), js.replace("dep.default", 'dep["default"]'));
	const mixed = "function fill(exports){" + getter + "}fill(module.exports);fill(document.body);";
	assert.throws(() => transform(mixed, both), /混用|不确定/);
});

test("导出替换沿用局部重命名, 不会重新引入保留字", () => {
	const src = "function init(float){" + getter.replace("dep.", "float.") + "}init(dep);";
	const ctx = { exports: {}, dep: { default: 1 } };
	const code = transform(src, { snapshot: true });
	run(code, ctx);
	assert.equal(ctx.exports.item, 1);
	assert.equal(transform(code), code);
});

test("间接调用保留普通属性并提供告警, 被覆盖的方法别名不得误替换", () => {
	const call = 'var d=Object.defineProperty; d(element,"key",desc);';
	const warnings = [];
	assert.equal(transform(call, { ...both, onWarning: w => warnings.push(w) }), call);
	assert.equal(warnings.length, 1);
	const shadow = 'var d=Object.defineProperty; d=other; d(exports,"__esModule",{value:true});';
	assert.equal(transform(shadow, both), shadow);
	const indirect =
		'function init(d){d(exports,"__esModule",{value:true})} init(Object.defineProperty);';
	assert.throws(() => transform(indirect), /--module-marker/);
	assert.equal(run(transform(indirect, both) + "exports.__esModule;", { exports: {} }), true);
	for (const invoke of [
		'd.call(Object,exports,"__esModule",{value:true})',
		'd.apply(null,[exports,"__esModule",{value:!0}])',
	]) {
		const js = "var d=Object.defineProperty;" + invoke;
		assert.throws(() => transform(js), /--module-marker/);
		assert.equal(run(transform(js, both) + ";exports.__esModule;", { exports: {} }), true);
	}
});
