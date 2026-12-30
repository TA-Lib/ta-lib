//! The Java server's `ta_abstract` JSON-RPC handlers (`TA_GetFuncInfo`,
//! `TA_Get{Input,OptInput,Output}ParameterInfo`, `abstract_for_each_func`,
//! `TA_FunctionDescriptionXML`), spliced into `TaCodegenServe` so `test_abstract.c`
//! compares Java's metadata with C's. Every answer reads the shipped
//! `io.github.talib.metadata` registry: a server-private copy would leave the
//! comparison blind to what ships.

/// The handler methods, as Java source for the `TaCodegenServe` class body.
pub fn generate() -> String {
    emit_handlers()
}

/// The metadata RPC handler methods + a JSON string-escaper. The XML facts are
/// measured at run time from the shipped `FunctionDescription`, not baked here.
#[allow(clippy::too_many_lines)]
fn emit_handlers() -> String {
    let mut s = String::new();
    s.push_str(
        r#"    // JSON string-escaper for metadata values (paramName/hint/... may contain quotes).
    static String absStr(String v) {
        if (v == null) return "\"\"";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            /* The full JSON string grammar, not just quote and backslash. The
               transport is NEWLINE-FRAMED (codegen_pipe reads to the next '\n'),
               so an unescaped control character in an error message would split
               one reply into two lines and hand the second to the NEXT request --
               desynchronising the stream permanently, which is worse than the
               crash the surrounding try/catch replaces. */
            switch (c) {
                case '"'  -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                case '\b' -> b.append("\\b");
                case '\f' -> b.append("\\f");
                case '\n' -> b.append("\\n");
                case '\r' -> b.append("\\r");
                case '\t' -> b.append("\\t");
                default -> {
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
                }
            }
        }
        b.append('"');
        return b.toString();
    }

    static io.github.talib.metadata.FuncInfo absFunc(String json) {
        return io.github.talib.metadata.Functions.byName(jsonString(json, "funcName"));
    }

    static String handleGetFuncInfo(String json) {
        io.github.talib.metadata.FuncInfo f = absFunc(json);
        if (f == null) return "{\"retCode\":2}";
        return "{\"name\":" + absStr(f.name()) + ",\"group\":" + absStr(f.group())
             + ",\"hint\":" + absStr(f.hint())
             + ",\"flags\":" + f.flags() + ",\"candleSettings\":" + f.candleSettings() + ",\"nbInput\":" + f.inputs().size()
             + ",\"nbOptInput\":" + f.optInputs().size() + ",\"nbOutput\":" + f.outputs().size() + "}";
    }

    static String handleGetFuncAttributes(String json) {
        io.github.talib.metadata.FuncInfo f = absFunc(json);
        if (f == null) return "{\"retCode\":2}";
        return "{\"attributes\":" + absStr(f.attributes()) + "}";
    }

    static String handleGetInputParameterInfo(String json) {
        io.github.talib.metadata.FuncInfo f = absFunc(json);
        int idx = jsonInt(json, "paramIndex");
        if (f == null || idx < 0 || idx >= f.inputs().size()) return "{\"retCode\":2}";
        io.github.talib.metadata.InputInfo ii = f.inputs().get(idx);
        return "{\"type\":" + ii.type().code() + ",\"paramName\":" + absStr(ii.paramName())
             + ",\"flags\":" + ii.flags() + "}";
    }

    static String handleGetOptInputParameterInfo(String json) {
        io.github.talib.metadata.FuncInfo f = absFunc(json);
        int idx = jsonInt(json, "paramIndex");
        if (f == null || idx < 0 || idx >= f.optInputs().size()) return "{\"retCode\":2}";
        io.github.talib.metadata.OptInputInfo o = f.optInputs().get(idx);
        StringBuilder b = new StringBuilder("{\"type\":").append(o.type().code())
            .append(",\"paramName\":").append(absStr(o.paramName()))
            .append(",\"flags\":").append(o.flags())
            .append(",\"displayName\":").append(absStr(o.displayName()))
            .append(",\"hint\":").append(absStr(o.hint()))
            .append(",\"defaultValue\":").append(o.defaultValue());
        if (o.domain() instanceof io.github.talib.metadata.OptInputDomain.RealRange d) {
            b.append(",\"min\":").append(d.min()).append(",\"max\":").append(d.max())
             .append(",\"precision\":").append(d.precision())
             .append(",\"suggestedStart\":").append(d.suggestedStart()).append(",\"suggestedEnd\":").append(d.suggestedEnd())
             .append(",\"suggestedIncrement\":").append(d.suggestedIncrement());
        } else if (o.domain() instanceof io.github.talib.metadata.OptInputDomain.IntegerRange d) {
            b.append(",\"min\":").append(d.min()).append(",\"max\":").append(d.max())
             .append(",\"suggestedStart\":").append(d.suggestedStart()).append(",\"suggestedEnd\":").append(d.suggestedEnd())
             .append(",\"suggestedIncrement\":").append(d.suggestedIncrement());
        } else if (o.domain() instanceof io.github.talib.metadata.OptInputDomain.IntegerList d) {
            b.append(",\"valueList\":").append(absStr(String.join(";",
                d.values().stream().map(v -> v.value() + "=" + v.name()).toList())));
        }
        b.append("}");
        return b.toString();
    }

    static String handleGetOutputParameterInfo(String json) {
        io.github.talib.metadata.FuncInfo f = absFunc(json);
        int idx = jsonInt(json, "paramIndex");
        if (f == null || idx < 0 || idx >= f.outputs().size()) return "{\"retCode\":2}";
        io.github.talib.metadata.OutputInfo oo = f.outputs().get(idx);
        return "{\"type\":" + oo.type().code() + ",\"paramName\":" + absStr(oo.paramName())
             + ",\"flags\":" + oo.flags() + "}";
    }

    static String handleForEachFunc() {
        StringBuilder b = new StringBuilder("{\"functions\":[");
        boolean first = true;
        for (io.github.talib.metadata.FuncInfo f : io.github.talib.metadata.Functions.all()) {
            if (!first) b.append(',');
            first = false;
            b.append("{\"name\":").append(absStr(f.name())).append(",\"group\":").append(absStr(f.group()))
             .append(",\"nbInput\":").append(f.inputs().size()).append(",\"nbOptInput\":").append(f.optInputs().size())
             .append(",\"nbOutput\":").append(f.outputs().size()).append("}");
        }
        b.append("]}");
        return b.toString();
    }

"#,
    );
    // TA_FunctionDescriptionXML: length + unsigned-byte-sum checksum, computed at
    // RUN TIME from the SHIPPED FunctionDescription.xml(). Baking the two numbers
    // at generation time made this leg unfailable -- it compared C's real bytes
    // against constants the generator derived from the same string C's own table
    // is built from (#164). Now both sides are real bytes.
    s.push_str(
        "    static String handleFunctionDescriptionXML() {\n\
        \x20       String xml = io.github.talib.metadata.FunctionDescription.xml();\n\
        \x20       long checksum = 0;\n\
        \x20       for (int i = 0; i < xml.length(); i++) {\n\
        \x20           checksum += xml.charAt(i) & 0xFF;\n\
        \x20       }\n\
        \x20       return \"{\\\"length\\\":\" + xml.length() + \",\\\"checksum\\\":\" + checksum + \"}\";\n\
        \x20   }\n\n",
    );
    s
}
