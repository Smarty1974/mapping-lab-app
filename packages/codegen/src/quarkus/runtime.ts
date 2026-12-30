/**
 * Runtime Java del progetto Quarkus generato. Riproduce la semantica del motore TypeScript
 * (`@mapping-lab/rule-engine`): stessi confronti, stesse conversioni, stessi aggregati.
 * `__PKG__` viene sostituito con il package scelto.
 */

const F_JAVA = String.raw`package __PKG__.runtime;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Funzioni del linguaggio delle espressioni. I valori sono String, Double, Boolean o null:
 * i CSV portano stringhe, che valgono come numeri quando lo sembrano (anche con la virgola decimale).
 */
public final class F {
    private static final Pattern NUM = Pattern.compile("^[+-]?(\\d+([.,]\\d*)?|[.,]\\d+)([eE][+-]?\\d+)?$");

    private F() {
    }

    // ───────────── conversioni ─────────────

    public static Double toNum(Object v) {
        if (v instanceof Double d) return d.isNaN() || d.isInfinite() ? null : d;
        if (v instanceof Number n) return n.doubleValue();
        if (!(v instanceof String s)) return null;
        String t = s.trim();
        if (!NUM.matcher(t).matches()) return null;
        try {
            return Double.parseDouble(t.contains(".") ? t : t.replace(',', '.'));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    public static String toStr(Object v) {
        if (v == null) return "";
        if (v instanceof Double d) return fmtNum(d);
        return String.valueOf(v);
    }

    /** Numeri interi senza ".0", come in JavaScript. */
    public static String fmtNum(double d) {
        if (d == Math.rint(d) && !Double.isInfinite(d) && Math.abs(d) < 1e15) return Long.toString((long) d);
        return Double.toString(d);
    }

    /** Rappresentazione leggibile per i messaggi (stringhe tra virgolette). */
    public static String fmt(Object v) {
        if (v == null) return "null";
        if (v instanceof String s) return "\"" + s.replace("\"", "\\\"") + "\"";
        return toStr(v);
    }

    public static boolean truthy(Object v) {
        if (v == null) return false;
        if (v instanceof Boolean b) return b;
        if (v instanceof Number n) return n.doubleValue() != 0;
        String s = v.toString().trim().toLowerCase();
        return !(s.equals("false") || s.equals("0") || s.isEmpty());
    }

    /** Confronto numerico se entrambi i lati sono numeri, altrimenti testuale; null se un lato è null. */
    public static Integer compare(Object a, Object b) {
        if (a == null || b == null) return null;
        Double na = toNum(a);
        Double nb = toNum(b);
        if (na != null && nb != null) return Double.compare(na, nb) == 0 || na.doubleValue() == nb.doubleValue() ? 0 : na < nb ? -1 : 1;
        if (a instanceof Boolean || b instanceof Boolean) return Integer.signum(String.valueOf(a).toLowerCase().compareTo(String.valueOf(b).toLowerCase()));
        return Integer.signum(toStr(a).compareTo(toStr(b)));
    }

    public static boolean eq(Object a, Object b) {
        if (a == null || b == null) return a == null && b == null;
        Integer c = compare(a, b);
        return c != null && c == 0;
    }

    /** Chiave normalizzata per raggruppamenti e distinct: "1.0" e "1" coincidono. */
    public static String key(Object v) {
        if (v == null) return "\u0000null";
        Double n = toNum(v);
        return n != null ? "n:" + fmtNum(n) : "s:" + v;
    }

    public static String key(List<Object> vs) {
        StringBuilder sb = new StringBuilder();
        for (Object v : vs) sb.append(key(v)).append('\u0001');
        return sb.toString();
    }

    // ───────────── operatori ─────────────

    public static Object lt(Object a, Object b) {
        Integer c = compare(a, b);
        return c != null && c < 0;
    }

    public static Object le(Object a, Object b) {
        Integer c = compare(a, b);
        return c != null && c <= 0;
    }

    public static Object gt(Object a, Object b) {
        Integer c = compare(a, b);
        return c != null && c > 0;
    }

    public static Object ge(Object a, Object b) {
        Integer c = compare(a, b);
        return c != null && c >= 0;
    }

    /** Decimale esatto (BigDecimal) se il valore è un numero, altrimenti null. */
    private static java.math.BigDecimal dec(Object v) {
        return toNum(v) == null ? null : Pic.decimal(v);
    }

    /** Come il laboratorio: niente zeri finali dopo una divisione, nessuna scala negativa. */
    private static String plain(java.math.BigDecimal d) {
        java.math.BigDecimal s = d.stripTrailingZeros();
        return (s.scale() < 0 ? s.setScale(0) : s).toPlainString();
    }

    public static Object add(Object a, Object b) {
        java.math.BigDecimal da = dec(a);
        java.math.BigDecimal db = dec(b);
        if (da != null && db != null) return da.add(db).toPlainString();
        if (a == null || b == null) return null;
        return toStr(a) + toStr(b);
    }

    public static Object sub(Object a, Object b) {
        java.math.BigDecimal da = dec(a);
        java.math.BigDecimal db = dec(b);
        return da == null || db == null ? null : da.subtract(db).toPlainString();
    }

    public static Object mul(Object a, Object b) {
        java.math.BigDecimal da = dec(a);
        java.math.BigDecimal db = dec(b);
        return da == null || db == null ? null : da.multiply(db).toPlainString();
    }

    public static Object div(Object a, Object b) {
        java.math.BigDecimal da = dec(a);
        java.math.BigDecimal db = dec(b);
        if (da == null || db == null) return null;
        if (db.signum() == 0) throw new EvalException("divisione per zero (" + fmt(a) + " / " + fmt(b) + ")");
        return plain(da.divide(db, 18, java.math.RoundingMode.HALF_UP));
    }

    public static Object mod(Object a, Object b) {
        java.math.BigDecimal da = dec(a);
        java.math.BigDecimal db = dec(b);
        if (da == null || db == null) return null;
        if (db.signum() == 0) throw new EvalException("divisione per zero (" + fmt(a) + " % " + fmt(b) + ")");
        return da.remainder(db).toPlainString();
    }

    public static Object neg(Object a) {
        java.math.BigDecimal d = dec(a);
        return d == null ? null : d.negate().toPlainString();
    }

    // ───────────── funzioni scalari ─────────────

    public static Object lower(Object x) {
        return x == null ? null : toStr(x).toLowerCase();
    }

    public static Object upper(Object x) {
        return x == null ? null : toStr(x).toUpperCase();
    }

    public static Object trim(Object x) {
        return x == null ? null : toStr(x).trim();
    }

    public static Object concat(Object... xs) {
        StringBuilder sb = new StringBuilder();
        for (Object x : xs) sb.append(toStr(x));
        return sb.toString();
    }

    public static Object substr(Object x, Object start, Object len) {
        if (x == null) return null;
        String s = toStr(x);
        Double st = toNum(start);
        int from = Math.max(0, (int) ((st == null ? 1 : st) - 1));
        if (from >= s.length()) return "";
        if (len == null) return s.substring(from);
        Double l = toNum(len);
        int n = (int) Math.max(0, l == null ? 0 : l);
        return s.substring(from, Math.min(s.length(), from + n));
    }

    public static Object replace(Object x, Object find, Object with) {
        return x == null ? null : toStr(x).replace(toStr(find), toStr(with));
    }

    public static Object coalesce(Object... xs) {
        for (Object x : xs) if (x != null) return x;
        return null;
    }

    public static Object pic(Object x, Object pic) {
        return Pic.toPic(x, toStr(pic), false);
    }

    public static Object roundPic(Object x, Object pic) {
        return Pic.toPic(x, toStr(pic), true);
    }

    public static Object implied(Object x, Object pic) {
        return Pic.implied(x, toStr(pic));
    }

    public static Object fitsPic(Object x, Object pic) {
        return Pic.fitsPic(x, toStr(pic));
    }

    public static Object toNumber(Object x) {
        return toNum(x);
    }

    public static Object toStringValue(Object x) {
        return x == null ? null : toStr(x);
    }

    public static Object round(Object x, Object digits) {
        Double n = toNum(x);
        if (n == null) return null;
        Double d = toNum(digits);
        double f = Math.pow(10, d == null ? 0 : d);
        return (double) Math.round(n * f) / f;
    }

    public static Object abs(Object x) {
        Double n = toNum(x);
        return n == null ? null : Math.abs(n);
    }

    public static Object len(Object x) {
        return x == null ? null : (double) toStr(x).length();
    }

    /** Data AAAA-MM-GG spostata di n giorni; 9999-12-31 resta tale; data non valida = null. */
    public static Object addDays(Object x, Object n) {
        if (x == null) return null;
        String d = toStr(x).trim();
        Double k = toNum(n);
        if (k == null || !d.matches("\\d{4}-\\d{2}-\\d{2}")) return null;
        if (d.equals("9999-12-31")) return d;
        try {
            java.time.LocalDate r = java.time.LocalDate.parse(d.replace("-", ""), java.time.format.DateTimeFormatter.BASIC_ISO_DATE.withResolverStyle(java.time.format.ResolverStyle.STRICT))
                    .plusDays((long) (double) k);
            if (r.getYear() < 1 || r.getYear() > 9999) return null;
            return String.format(java.util.Locale.ROOT, "%04d-%02d-%02d", r.getYear(), r.getMonthValue(), r.getDayOfMonth());
        } catch (java.time.DateTimeException e) {
            return null;
        }
    }

    // ───────────── predicati ─────────────

    public static Object notNull(Object x) {
        return x != null;
    }

    public static Object isNull(Object x) {
        return x == null;
    }

    public static Object notEmpty(Object x) {
        return x != null && !toStr(x).trim().isEmpty();
    }

    public static Object isNumber(Object x) {
        return toNum(x) != null;
    }

    public static Object in(Object x, Object... values) {
        for (Object v : values) if (eq(x, v)) return true;
        return false;
    }

    public static Object matches(Object x, Object regex) {
        if (x == null) return false;
        try {
            return Pattern.compile(toStr(regex)).matcher(toStr(x)).find();
        } catch (RuntimeException e) {
            throw new EvalException("espressione regolare non valida: " + toStr(regex));
        }
    }

    public static Object between(Object x, Object lo, Object hi) {
        Integer a = compare(x, lo);
        Integer b = compare(x, hi);
        return a != null && b != null && a >= 0 && b <= 0;
    }

    // ───────────── aggregati ─────────────

    /** Aggrega i valori di un gruppo; con countRows conta le righe ($rows). */
    public static Object agg(String name, List<Object> values, int rowCount, boolean countRows) {
        List<Object> present = new ArrayList<>();
        for (Object v : values) if (v != null) present.add(v);
        switch (name) {
            case "count":
                return (double) (countRows ? rowCount : present.size());
            case "count_distinct": {
                Set<String> keys = new HashSet<>();
                for (Object v : present) keys.add(key(v));
                return (double) keys.size();
            }
            case "sum":
            case "avg": {
                java.math.BigDecimal total = java.math.BigDecimal.ZERO;
                int n = 0;
                for (Object v : present) {
                    java.math.BigDecimal d = dec(v);
                    if (d != null) {
                        total = total.add(d);
                        n++;
                    }
                }
                if (n == 0) return null;
                return name.equals("sum") ? total.toPlainString() : plain(total.divide(java.math.BigDecimal.valueOf(n), 18, java.math.RoundingMode.HALF_UP));
            }
            case "min":
            case "max": {
                Object best = null;
                for (Object v : present) {
                    Integer c = best == null ? null : compare(v, best);
                    if (best == null || (c != null && (name.equals("min") ? c < 0 : c > 0))) best = v;
                }
                return best;
            }
            case "first":
                return values.isEmpty() ? null : values.get(0);
            case "last":
                return values.isEmpty() ? null : values.get(values.size() - 1);
            default:
                throw new EvalException("aggregato sconosciuto: " + name);
        }
    }

    /** Errore di valutazione di un'espressione: il campo vale null e l'errore finisce nelle note. */
    public static final class EvalException extends RuntimeException {
        public EvalException(String message) {
            super(message);
        }
    }
}
`;

const CSV_JAVA = String.raw`package __PKG__.runtime;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** CSV secondo RFC 4180: virgolette, virgolette raddoppiate, a capo nei campi. Celle vuote = null. */
public final class Csv {
    private Csv() {
    }

    public record Table(List<String> columns, List<Map<String, Object>> rows, List<String> warnings) {
    }

    public static char detectSeparator(String text) {
        String first = text.lines().findFirst().orElse("");
        char best = ',';
        int bestCount = 0;
        for (char c : new char[] {',', ';', '|', '\t'}) {
            int n = 0;
            for (int i = 0; i < first.length(); i++) if (first.charAt(i) == c) n++;
            if (n > bestCount) {
                best = c;
                bestCount = n;
            }
        }
        return best;
    }

    public static Table parse(String text, char sep) {
        List<List<String>> records = new ArrayList<>();
        List<String> warnings = new ArrayList<>();
        List<String> record = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        boolean fieldStarted = false;
        String src = text.startsWith("\uFEFF") ? text.substring(1) : text;
        int i = 0;
        while (i < src.length()) {
            char c = src.charAt(i);
            if (quoted) {
                if (c == '"') {
                    if (i + 1 < src.length() && src.charAt(i + 1) == '"') {
                        field.append('"');
                        i += 2;
                        continue;
                    }
                    quoted = false;
                    i++;
                    continue;
                }
                field.append(c);
                i++;
                continue;
            }
            if (c == '"' && field.length() == 0) {
                quoted = true;
                fieldStarted = true;
                i++;
            } else if (c == sep) {
                record.add(field.toString());
                field.setLength(0);
                fieldStarted = true;
                i++;
            } else if (c == '\n' || c == '\r') {
                record.add(field.toString());
                field.setLength(0);
                if (!(record.size() == 1 && record.get(0).isEmpty())) records.add(record);
                record = new ArrayList<>();
                fieldStarted = false;
                i += c == '\r' && i + 1 < src.length() && src.charAt(i + 1) == '\n' ? 2 : 1;
            } else {
                field.append(c);
                fieldStarted = true;
                i++;
            }
        }
        if (quoted) warnings.add("virgolette non chiuse alla fine del file");
        if (field.length() > 0 || fieldStarted || !record.isEmpty()) {
            record.add(field.toString());
            if (!(record.size() == 1 && record.get(0).isEmpty())) records.add(record);
        }
        List<String> columns = new ArrayList<>();
        if (!records.isEmpty()) {
            List<String> header = records.remove(0);
            for (int j = 0; j < header.size(); j++) {
                String h = header.get(j).trim();
                columns.add(h.isEmpty() ? "col_" + (j + 1) : h);
            }
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int n = 0; n < records.size(); n++) {
            List<String> r = records.get(n);
            if (r.size() != columns.size()) warnings.add("riga " + (n + 1) + ": " + r.size() + " campi invece di " + columns.size());
            Map<String, Object> row = new LinkedHashMap<>();
            for (int j = 0; j < columns.size(); j++) {
                String v = j < r.size() ? r.get(j) : null;
                row.put(columns.get(j), v == null || v.isEmpty() ? null : v);
            }
            rows.add(row);
        }
        return new Table(columns, rows, warnings);
    }

    public static String write(List<String> columns, List<Map<String, Object>> rows, char sep) {
        StringBuilder sb = new StringBuilder();
        appendRow(sb, new ArrayList<>(columns), sep);
        for (Map<String, Object> r : rows) {
            List<Object> vals = new ArrayList<>();
            for (String c : columns) vals.add(r.get(c));
            appendRow(sb, vals, sep);
        }
        return sb.toString();
    }

    private static void appendRow(StringBuilder sb, List<?> vals, char sep) {
        for (int i = 0; i < vals.size(); i++) {
            if (i > 0) sb.append(sep);
            Object v = vals.get(i);
            if (v == null) continue;
            String s = F.toStr(v);
            if (s.indexOf(sep) >= 0 || s.contains("\"") || s.contains("\n") || s.contains("\r")) sb.append('"').append(s.replace("\"", "\"\"")).append('"');
            else sb.append(s);
        }
        sb.append('\n');
    }
}
`;

const SRCROW_JAVA = String.raw`package __PKG__.runtime;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Riga sorgente: un oggetto per namespace (input) e la provenienza. Dopo una outer join un namespace può essere null. */
public final class SrcRow {
    public final Map<String, Map<String, Object>> ns;
    public final List<String> origin;

    public SrcRow(Map<String, Map<String, Object>> ns, List<String> origin) {
        this.ns = ns;
        this.origin = origin;
    }

    /** Valore di src.<namespace>.<campo>. */
    public Object get(String namespace, String field) {
        Map<String, Object> m = ns.get(namespace);
        return m == null ? null : m.get(field);
    }

    /** Valore di un campo cercato in tutti i namespace (src.<join>.<campo>). */
    public Object any(String field) {
        for (Map<String, Object> m : ns.values()) if (m != null && m.containsKey(field)) return m.get(field);
        return null;
    }

    public static Map<String, Map<String, Object>> merge(Map<String, Map<String, Object>> a, Map<String, Map<String, Object>> b) {
        Map<String, Map<String, Object>> out = new LinkedHashMap<>(a);
        out.putAll(b);
        return out;
    }
}
`;

const OPS_JAVA = String.raw`package __PKG__.runtime;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;

/** Operazioni della pipeline: lettura, join, window, expand, reduce. */
public final class Ops {
    private Ops() {
    }

    public static String require(Map<String, String> inputs, String name, RunResult res) {
        String v = inputs.get(name);
        if (v == null || v.isBlank()) {
            res.errors.add("Input \"" + name + "\" mancante");
            return "";
        }
        return v;
    }

    /** Legge un input CSV; separatore null = rilevato dal contenuto. */
    public static List<SrcRow> load(String name, String content, Character separator, RunResult res, Map<String, Set<String>> columns) {
        char sep = separator != null ? separator : Csv.detectSeparator(content);
        Csv.Table t = Csv.parse(content, sep);
        for (String w : t.warnings()) res.notes.add(name + ": " + w);
        columns.put(name, new HashSet<>(t.columns()));
        List<SrcRow> out = new ArrayList<>();
        int n = 0;
        for (Map<String, Object> r : t.rows()) {
            Map<String, Map<String, Object>> ns = new LinkedHashMap<>();
            ns.put(name, r);
            out.add(new SrcRow(ns, List.of(name + "#" + (++n))));
        }
        return out;
    }

    /**
     * Legge un input host: byte in base64 decodificati con il tracciato del copybook.
     * Se il contenuto non è base64 (es. un CSV di prova) lo legge come CSV.
     */
    public static List<SrcRow> loadHost(String name, String content, Host.Layout layout, Host.Options opts, RunResult res, Map<String, Set<String>> columns) {
        String compact = content.replaceAll("\\s", "");
        byte[] data = null;
        if (compact.matches("[A-Za-z0-9+/]*={0,2}") && compact.length() % 4 == 0 && !compact.isEmpty()) {
            try {
                data = java.util.Base64.getDecoder().decode(compact);
            } catch (IllegalArgumentException e) {
                data = null;
            }
        }
        if (data == null || (!opts.variable && !opts.lines && data.length % layout.recordLength() != 0)) return load(name, content, null, res, columns);
        List<String> warnings = new ArrayList<>();
        List<Map<String, Object>> rows = Host.decodeAll(data, layout, opts, warnings);
        for (String w : warnings) res.notes.add(name + ": " + w);
        Set<String> cols = new java.util.LinkedHashSet<>();
        for (Host.Field f : layout.fields()) if (!f.filler()) cols.add(f.column());
        columns.put(name, cols);
        List<SrcRow> out = new ArrayList<>();
        int n = 0;
        for (Map<String, Object> r : rows) {
            Map<String, Map<String, Object>> ns = new LinkedHashMap<>();
            ns.put(name, r);
            out.add(new SrcRow(ns, List.of(name + "#" + (++n))));
        }
        return out;
    }

    /** Scrive il target nel tracciato host; le righe non rappresentabili diventano scarti. */
    public static void writeHost(RunResult.Target tr, Host.Layout layout, Host.Options opts) {
        Host.Encoded enc = Host.encodeAll(tr.rows, layout, opts);
        tr.outputFormat = "host";
        tr.outputBase64 = java.util.Base64.getEncoder().encodeToString(enc.bytes());
        tr.outputRecords = enc.records();
        tr.encodeErrors = enc.errors().size();
        for (Host.RowError e : enc.errors()) {
            List<String> reasons = new ArrayList<>();
            for (String m : e.messages()) reasons.add("non scrivibile nel tracciato host: " + m);
            tr.rejected.add(new RunResult.Rejected(tr.rows.get(e.row()), reasons));
        }
    }

    /** Hash join: le chiavi con un null non si abbinano mai. */
    public static List<SrcRow> join(List<SrcRow> left, List<SrcRow> right, List<Function<SrcRow, Object>> lk, List<Function<SrcRow, Object>> rk, String how,
            List<String> leftNs, List<String> rightNs) {
        Map<String, List<Integer>> index = new LinkedHashMap<>();
        for (int i = 0; i < right.size(); i++) {
            String k = joinKey(rk, right.get(i));
            if (k != null) index.computeIfAbsent(k, x -> new ArrayList<>()).add(i);
        }
        List<SrcRow> out = new ArrayList<>();
        Set<Integer> matchedRight = new HashSet<>();
        for (SrcRow l : left) {
            String k = joinKey(lk, l);
            List<Integer> matches = k == null ? List.of() : index.getOrDefault(k, List.of());
            if (matches.isEmpty()) {
                if (how.equals("left") || how.equals("full")) out.add(new SrcRow(SrcRow.merge(l.ns, empty(rightNs)), l.origin));
                continue;
            }
            for (int m : matches) {
                matchedRight.add(m);
                SrcRow r = right.get(m);
                List<String> origin = new ArrayList<>(l.origin);
                origin.addAll(r.origin);
                out.add(new SrcRow(SrcRow.merge(l.ns, r.ns), origin));
            }
        }
        if (how.equals("right") || how.equals("full")) {
            for (int i = 0; i < right.size(); i++) {
                if (!matchedRight.contains(i)) out.add(new SrcRow(SrcRow.merge(empty(leftNs), right.get(i).ns), right.get(i).origin));
            }
        }
        return out;
    }

    /** Righe distinte per le chiavi: una per chiave (la prima), nel namespace della nuova sorgente. */
    /** Sorgente di tipo target: le righe valide del target, ognuna nel namespace della sorgente. */
    public static List<SrcRow> fromTarget(String name, RunResult.Target t, Map<String, Set<String>> columns) {
        List<SrcRow> out = new ArrayList<>();
        int i = 0;
        for (Map<String, Object> row : t.rows) {
            Map<String, Map<String, Object>> ns = new LinkedHashMap<>();
            ns.put(name, new LinkedHashMap<>(row));
            out.add(new SrcRow(ns, List.of(t.name + "#" + (++i))));
        }
        columns.put(name, new java.util.HashSet<>(t.columns));
        return out;
    }

    /** filter: le righe che rispettano le regole; con rename il namespace prende il nome del filtro. */
    public static List<SrcRow> filter(List<SrcRow> rows, java.util.function.Predicate<SrcRow> ok, String from, String to, Map<String, Set<String>> columns) {
        List<SrcRow> out = new ArrayList<>();
        for (SrcRow r : rows) {
            if (!ok.test(r)) continue;
            if (from == null) out.add(r);
            else {
                Map<String, Map<String, Object>> ns = new LinkedHashMap<>();
                ns.put(to, r.ns.get(from));
                out.add(new SrcRow(ns, r.origin));
            }
        }
        if (from != null) columns.put(to, new java.util.HashSet<>(columns.getOrDefault(from, Set.of())));
        return out;
    }

    /** Scarti di un passo a monte, con il suo nome davanti al motivo. */
    public static void addUpstream(RunResult.Target tr, RunResult.Target up, String name) {
        for (RunResult.Rejected r : up.ownRejected) {
            List<String> why = new ArrayList<>();
            for (String m : r.reasons) why.add(name + ": " + m);
            tr.rejected.add(new RunResult.Rejected(r.values, why));
        }
        tr.mapped += up.ownRejected.size();
    }

    public static List<SrcRow> distinct(List<SrcRow> rows, List<Function<SrcRow, Object>> keys, String name, List<String> cols) {
        Map<String, SrcRow> seen = new LinkedHashMap<>();
        for (SrcRow r : rows) {
            List<Object> vs = new ArrayList<>();
            for (Function<SrcRow, Object> f : keys) vs.add(f.apply(r));
            String k = F.key(vs);
            if (seen.containsKey(k)) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            for (int i = 0; i < cols.size(); i++) m.put(cols.get(i), vs.get(i));
            Map<String, Map<String, Object>> ns = new LinkedHashMap<>();
            ns.put(name, m);
            seen.put(k, new SrcRow(ns, r.origin));
        }
        return new ArrayList<>(seen.values());
    }

    private static String joinKey(List<Function<SrcRow, Object>> fs, SrcRow r) {
        List<Object> vs = new ArrayList<>();
        for (Function<SrcRow, Object> f : fs) {
            Object v = f.apply(r);
            if (v == null) return null;
            vs.add(v);
        }
        return F.key(vs);
    }

    private static Map<String, Map<String, Object>> empty(List<String> names) {
        Map<String, Map<String, Object>> m = new LinkedHashMap<>();
        for (String n : names) m.put(n, null);
        return m;
    }

    /**
     * Calcola una window: per ogni riga l'aggregato sul gruppo di righe con la stessa chiave.
     * value è null per count($rows).
     */
    public static Object[] window(List<SrcRow> src, List<Map<String, Object>> tgt, BiFunction<SrcRow, Map<String, Object>, List<Object>> key,
            BiFunction<SrcRow, Map<String, Object>, Object> value, String agg) {
        int n = src.size();
        Map<String, List<Integer>> groups = new LinkedHashMap<>();
        Object[] vals = new Object[n];
        for (int i = 0; i < n; i++) {
            groups.computeIfAbsent(F.key(key.apply(src.get(i), tgt.get(i))), x -> new ArrayList<>()).add(i);
            vals[i] = value == null ? null : value.apply(src.get(i), tgt.get(i));
        }
        Object[] out = new Object[n];
        for (List<Integer> idx : groups.values()) {
            List<Object> vs = new ArrayList<>();
            for (int i : idx) vs.add(vals[i]);
            Object v = F.agg(agg, vs, idx.size(), value == null);
            for (int i : idx) out[i] = v;
        }
        return out;
    }

    /** Estrae una colonna da righe target. */
    public static List<Object> col(List<Map<String, Object>> rows, Function<Map<String, Object>, Object> f) {
        List<Object> out = new ArrayList<>();
        for (Map<String, Object> r : rows) out.add(f.apply(r));
        return out;
    }

    /** Estrae una colonna da righe sorgente. */
    public static List<Object> colSrc(List<SrcRow> rows, Function<SrcRow, Object> f) {
        List<Object> out = new ArrayList<>();
        for (SrcRow r : rows) out.add(f.apply(r));
        return out;
    }

    /** unpivot: una riga per ogni colonna (saltando i null se skipNull). */
    public static List<Map<String, Object>> unpivot(List<Map<String, Object>> rows, List<String> cols, String into, List<String> drop, boolean skipNull) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            for (String c : cols) {
                Object v = r.get(c);
                if (skipNull && v == null) continue;
                Map<String, Object> copy = new LinkedHashMap<>(r);
                for (String d : drop) copy.remove(d);
                copy.put(into, v);
                out.add(copy);
            }
        }
        return out;
    }

    /** split: una riga per ogni parte non vuota della colonna. */
    public static List<Map<String, Object>> split(List<Map<String, Object>> rows, String col, String sep, String into, List<String> drop, boolean skipNull) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            Object v = r.get(col);
            List<Object> parts = new ArrayList<>();
            if (v != null) {
                for (String p : F.toStr(v).split(java.util.regex.Pattern.quote(sep), -1)) if (!p.trim().isEmpty()) parts.add(p.trim());
            } else parts.add(null);
            for (Object p : parts) {
                if (skipNull && p == null) continue;
                Map<String, Object> copy = new LinkedHashMap<>(r);
                for (String d : drop) copy.remove(d);
                copy.put(into, p);
                out.add(copy);
            }
        }
        return out;
    }

    /** Aggregato di un gruppo (reduce.aggregate). */
    public interface GroupAgg extends Function<List<Map<String, Object>>, Object> {
    }

    /**
     * reduce: raggruppa per groupBy e tiene una riga per gruppo.
     * keep: "first", "last", "min" o "max" (con keepField); maintain vuoto = tutti i campi.
     */
    public static List<Map<String, Object>> reduce(List<Map<String, Object>> rows, List<String> columns, List<String> groupBy, String keep, String keepField,
            List<String> maintain, Map<String, GroupAgg> aggregates) {
        return reduce(rows, columns, groupBy, keep, keepField, maintain, aggregates, List.of(), null);
    }

    /** Come sopra; i campi strict devono valere uguale in tutto il gruppo, altrimenti il gruppo va negli scarti. */
    public static List<Map<String, Object>> reduce(List<Map<String, Object>> rows, List<String> columns, List<String> groupBy, String keep, String keepField,
            List<String> maintain, Map<String, GroupAgg> aggregates, List<String> strict, RunResult.Target tr) {
        Map<String, List<Map<String, Object>>> groups = new LinkedHashMap<>();
        for (Map<String, Object> r : rows) {
            List<Object> k = new ArrayList<>();
            for (String g : groupBy) k.add(r.get(g));
            groups.computeIfAbsent(F.key(k), x -> new ArrayList<>()).add(r);
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (List<Map<String, Object>> members : groups.values()) {
            List<String> why = new ArrayList<>();
            for (String f : strict) {
                java.util.Set<String> vals = new java.util.HashSet<>();
                for (Map<String, Object> m : members) vals.add(F.key(java.util.Collections.singletonList(m.get(f))));
                if (vals.size() > 1) why.add("maintain " + f + ": valori diversi nel gruppo");
            }
            if (!why.isEmpty()) {
                for (Map<String, Object> m : members) tr.rejected.add(new RunResult.Rejected(m, why));
                continue;
            }
            Map<String, Object> kept = members.get(0);
            if (keep.equals("last")) kept = members.get(members.size() - 1);
            else if (keep.equals("min") || keep.equals("max")) {
                for (Map<String, Object> m : members) {
                    Integer c = F.compare(m.get(keepField), kept.get(keepField));
                    if (kept.get(keepField) == null && m.get(keepField) != null) kept = m;
                    else if (c != null && (keep.equals("min") ? c < 0 : c > 0)) kept = m;
                }
            }
            Map<String, Object> values = new LinkedHashMap<>();
            if (maintain.isEmpty()) values.putAll(kept);
            else for (String c : columns) if (groupBy.contains(c) || maintain.contains(c)) values.put(c, kept.get(c));
            for (Map.Entry<String, GroupAgg> a : aggregates.entrySet()) values.put(a.getKey(), a.getValue().apply(members));
            out.add(values);
        }
        return out;
    }

    private record Span(Map<String, Object> row, long from, long to, Double prio, int seq) {
    }

    private static final long NEVER = Long.MIN_VALUE;
    private static final long FOREVER = Long.MAX_VALUE;

    /** Giorno epoch di una data AAAA-MM-GG (anche con l'ora dopo); null se vuota; eccezione se non valida. */
    private static Long day(Object v) {
        if (v == null) return null;
        String s = F.toStr(v).trim();
        if (s.isEmpty()) return null;
        if (s.length() < 10 || !s.substring(0, 10).matches("\\d{4}-\\d{2}-\\d{2}")) throw new IllegalArgumentException(s);
        return java.time.LocalDate.parse(s.substring(0, 10)).toEpochDay();
    }

    /** Ordine totale degli ordinamenti: prima i null, poi i numeri (ordine numerico), poi i testi. Come il laboratorio. */
    public static int orderCompare(Object a, Object b) {
        if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
        Double na = F.toNum(a);
        Double nb = F.toNum(b);
        if ((na == null) != (nb == null)) return na == null ? 1 : -1;
        if (na != null && na.doubleValue() != nb.doubleValue()) return na < nb ? -1 : 1;
        return Integer.signum(F.toStr(a).compareTo(F.toStr(b)));
    }

    /**
     * Ordinamento stabile per i campi by (desc inverte) e progressivo facoltativo in numberField: uno per riga o
     * uno per gruppo di per (i primi campi di by); con width > 0 è testo con gli zeri davanti.
     */
    public static List<Map<String, Object>> order(List<Map<String, Object>> rows, List<String> by, List<Boolean> desc, String numberField,
            List<String> per, long start, int width) {
        List<Map<String, Object>> out = new ArrayList<>(rows);
        out.sort((x, y) -> {
            for (int i = 0; i < by.size(); i++) {
                int c = orderCompare(x.get(by.get(i)), y.get(by.get(i)));
                if (c != 0) return desc.get(i) ? -c : c;
            }
            return 0;
        });
        if (numberField == null) return out;
        long n = start - 1;
        String prev = null;
        for (Map<String, Object> r : out) {
            String k = null;
            if (!per.isEmpty()) {
                List<Object> vs = new ArrayList<>();
                for (String p : per) vs.add(r.get(p));
                k = F.key(vs);
            }
            if (k == null || !k.equals(prev)) n++;
            prev = k;
            Object v;
            if (width > 0) {
                String d = Long.toString(Math.abs(n));
                String pad = d.length() >= width - (n < 0 ? 1 : 0) ? d : "0".repeat(width - (n < 0 ? 1 : 0) - d.length()) + d;
                v = n < 0 ? "-" + pad : pad;
            } else v = n;
            r.put(numberField, v);
        }
        return out;
    }

    /**
     * Linea temporale di validità per gruppo: segmenti contigui senza sovrapposizioni. In ogni giorno vale la riga
     * con priorità più alta, a parità quella iniziata più di recente, poi la prima letta. Come il laboratorio.
     */
    public static List<Map<String, Object>> timeline(List<Map<String, Object>> rows, List<String> groupBy, String from, String to, String priority,
            List<String> merge) {
        Map<String, List<Span>> groups = new LinkedHashMap<>();
        int seq = 0;
        for (Map<String, Object> r : rows) {
            seq++;
            long f, t;
            try {
                Long fd = day(r.get(from));
                Long td = day(r.get(to));
                f = fd == null ? NEVER : fd;
                String tv = r.get(to) == null ? "" : F.toStr(r.get(to)).trim();
                t = td == null || (tv.length() >= 10 && tv.substring(0, 10).compareTo("9999-12-31") >= 0) ? FOREVER : td;
            } catch (RuntimeException e) {
                continue;
            }
            if (f > t) continue;
            Double p = priority == null ? Double.valueOf(0) : F.toNum(r.get(priority));
            List<Object> k = new ArrayList<>();
            for (String g : groupBy) k.add(r.get(g));
            groups.computeIfAbsent(F.key(k), x -> new ArrayList<>()).add(new Span(r, f, t, p, seq));
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (List<Span> members : groups.values()) {
            java.util.TreeSet<Long> cuts = new java.util.TreeSet<>();
            for (Span m : members) {
                cuts.add(m.from());
                if (m.to() != FOREVER) cuts.add(m.to() + 1);
            }
            List<Long> cs = new ArrayList<>(cuts);
            List<Object[]> segs = new ArrayList<>(); // {start, end, winner}
            for (int i = 0; i < cs.size(); i++) {
                long start = cs.get(i);
                long end = i + 1 < cs.size() ? cs.get(i + 1) - 1 : FOREVER;
                Span win = null;
                for (Span m : members) {
                    if (m.from() > start || start > m.to()) continue;
                    if (win == null || better(m, win)) win = m;
                }
                if (win == null) continue;
                Object[] last = segs.isEmpty() ? null : segs.get(segs.size() - 1);
                if (last != null && (long) last[1] != FOREVER && (long) last[1] + 1 == start && same((Span) last[2], win, merge)) last[1] = end;
                else segs.add(new Object[] {start, end, win});
            }
            for (Object[] sg : segs) {
                Span w = (Span) sg[2];
                Map<String, Object> v = new LinkedHashMap<>(w.row());
                long start = (long) sg[0], end = (long) sg[1];
                v.put(from, start == NEVER ? w.row().get(from) : java.time.LocalDate.ofEpochDay(start).toString());
                v.put(to, end == FOREVER ? w.row().get(to) : java.time.LocalDate.ofEpochDay(end).toString());
                out.add(v);
            }
        }
        return out;
    }

    private static boolean better(Span a, Span b) {
        int c = cmpPrio(a.prio(), b.prio());
        if (c != 0) return c > 0;
        if (a.from() != b.from()) return a.from() > b.from();
        return a.seq() < b.seq();
    }

    private static int cmpPrio(Double a, Double b) {
        if (a == null) return b == null ? 0 : -1;
        if (b == null) return 1;
        return a.compareTo(b);
    }

    private static boolean same(Span a, Span b, List<String> merge) {
        if (merge.isEmpty()) return a == b;
        for (String c : merge) if (!F.key(a.row().get(c)).equals(F.key(b.row().get(c)))) return false;
        return true;
    }

    /** Allinea ogni riga all'elenco di colonne (null dove manca). */
    public static void align(List<Map<String, Object>> rows, List<String> columns) {
        for (int i = 0; i < rows.size(); i++) {
            Map<String, Object> r = rows.get(i);
            Map<String, Object> o = new LinkedHashMap<>();
            for (String c : columns) o.put(c, r.get(c));
            rows.set(i, o);
        }
    }
}
`;

const RESULT_JAVA = String.raw`package __PKG__.runtime;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Esito di un'esecuzione: dati prodotti, scarti, quadrature e decisione della policy. */
public final class RunResult {
    public String key;
    public String version;
    /** ACCEPTED, REJECTED o ERROR. */
    public String status = "ACCEPTED";
    public final List<String> errors = new ArrayList<>();
    public final List<String> notes = new ArrayList<>();
    public final List<Target> targets = new ArrayList<>();

    public RunResult(String key, String version) {
        this.key = key;
        this.version = version;
    }

    public Target target(String name) {
        for (Target t : targets) if (t.name.equals(name)) return t;
        return null;
    }

    public static final class Target {
        public String name;
        public String rejectedName;
        public List<String> columns = new ArrayList<>();
        public List<Map<String, Object>> rows = new ArrayList<>();
        public final List<Rejected> rejected = new ArrayList<>();
        /** Scarti di questo passo soltanto (senza quelli dei passi a monte). */
        public List<Rejected> ownRejected = new ArrayList<>();
        /** Passo intermedio del formato pipeline: non è un'uscita. */
        public boolean internal;
        public final List<Check> reconcile = new ArrayList<>();
        public int mapped;
        public Policy policy;
        /** Uscita nel formato dichiarato: per host i byte in base64. */
        public String outputFormat = "rows";
        public String outputBase64;
        public int outputRecords;
        public int encodeErrors;

        public Target(String name, String rejectedName) {
            this.name = name;
            this.rejectedName = rejectedName;
        }
    }

    public static final class Rejected {
        public Map<String, Object> values;
        public List<String> reasons;

        public Rejected(Map<String, Object> values, List<String> reasons) {
            this.values = new LinkedHashMap<>(values);
            this.reasons = reasons;
        }
    }

    public static final class Check {
        public String check;
        public boolean passed;
        public Map<String, Object> terms = new LinkedHashMap<>();
        public String error;

        public Check(String check) {
            this.check = check;
        }

        /** Registra il valore di un termine della quadratura (per l'evidenza) e lo restituisce. */
        public Object term(String expr, Object value) {
            terms.put(expr, value);
            return value;
        }
    }

    public static final class Policy {
        public String acceptance;
        public double minRate;
        public int valid;
        public int rejected;
        public Double rate;
        public boolean rowsPassed;
        public boolean reconcilePassed;
        public boolean passed;
        public final List<String> reasons = new ArrayList<>();
    }

    /** Applica la policy al target e aggiorna lo stato complessivo. */
    public void applyPolicy(Target t, String acceptance, double minRate, boolean reconcileBlocks) {
        Policy p = new Policy();
        p.acceptance = acceptance;
        p.minRate = minRate;
        p.rejected = t.rejected.size() - t.encodeErrors;
        p.valid = t.mapped - p.rejected;
        p.rate = t.mapped == 0 ? null : (double) p.valid / t.mapped;
        switch (acceptance) {
            case "threshold" -> {
                p.rowsPassed = p.rate == null || p.rate >= minRate;
                p.reasons.add(p.rate == null ? "nessuna riga mappata" : String.format(java.util.Locale.ROOT, "righe valide %d/%d = %.1f%% (soglia %.1f%%)", p.valid, t.mapped, p.rate * 100, minRate * 100));
            }
            case "strict" -> {
                p.rowsPassed = p.rejected == 0;
                p.reasons.add(p.rowsPassed ? "nessuna riga scartata" : "righe scartate: " + p.rejected);
            }
            default -> {
                p.rowsPassed = true;
                p.reasons.add("acceptance lenient");
            }
        }
        p.reconcilePassed = t.reconcile.stream().allMatch(c -> c.passed);
        if (!p.reconcilePassed) p.reasons.add("quadrature fallite" + (reconcileBlocks ? "" : " (solo avviso)"));
        if (t.encodeErrors > 0) p.reasons.add(t.encodeErrors + " righe non entrano nel tracciato host di uscita");
        p.passed = p.rowsPassed && (p.reconcilePassed || !reconcileBlocks) && t.encodeErrors == 0;
        t.policy = p;
    }

    public void finish() {
        if (!errors.isEmpty()) status = "ERROR";
        else status = targets.stream().allMatch(t -> t.policy != null && t.policy.passed) ? "ACCEPTED" : "REJECTED";
    }

    /** Report markdown dell'esecuzione (blocco report della regola); con debug le prime n righe di dati e scarti. */
    public String report;

    public String markdown(boolean debug, int n) {
        StringBuilder b = new StringBuilder();
        b.append("# Report ").append(key).append(' ').append(version).append("\n\n- esito: **").append(status).append("**\n\n");
        if (!errors.isEmpty()) b.append("## Errori\n\n").append(String.join("\n", errors.stream().map(e -> "- " + e).toList())).append("\n\n");
        b.append("## Target\n\n| target | righe | scarti | esito | motivi |\n| --- | --- | --- | --- | --- |\n");
        for (Target t : targets)
            b.append("| ").append(t.name).append(" | ").append(t.rows.size()).append(" | ").append(t.rejected.size()).append(" | ")
                    .append(t.policy != null && t.policy.passed ? "ACCETTATO" : "RIFIUTATO").append(" | ").append(cell(t.policy == null ? "" : String.join("; ", t.policy.reasons))).append(" |\n");
        b.append("\n## Quadrature\n\n| target | controllo | esito | valori |\n| --- | --- | --- | --- |\n");
        for (Target t : targets)
            for (Check c : t.reconcile) b.append("| ").append(t.name).append(" | ").append(cell(c.check)).append(" | ").append(c.passed ? "✔" : "✘").append(" | ").append(cell(c.terms + (c.error == null ? "" : " " + c.error))).append(" |\n");
        Map<String, Integer> why = new LinkedHashMap<>();
        for (Target t : targets) for (Rejected r : t.rejected) for (String m : r.reasons) why.merge(t.name + " | " + cell(m), 1, Integer::sum);
        if (!why.isEmpty()) {
            b.append("\n## Scarti per motivo\n\n| target | motivo | righe |\n| --- | --- | --- |\n");
            why.forEach((k, v) -> b.append("| ").append(k).append(" | ").append(v).append(" |\n"));
        }
        if (debug) {
            b.append("\n## Dati (prime ").append(n).append(" righe)\n\n> Contiene dati reali: trattare il report come i dati elaborati.\n");
            for (Target t : targets) {
                b.append("\n### ").append(t.name).append("\n\n").append(table(t.columns, t.rows, n));
                List<Map<String, Object>> rej = new ArrayList<>();
                for (Rejected r : t.rejected) rej.add(r.values);
                if (!rej.isEmpty()) b.append("\n### ").append(t.rejectedName).append("\n\n").append(table(new ArrayList<>(rej.get(0).keySet()), rej, n));
            }
        }
        return b.toString();
    }

    private static String cell(Object v) {
        return v == null ? "" : String.valueOf(v).replace("|", "\\|").replace("\n", " ");
    }

    private static String table(List<String> cols, List<Map<String, Object>> rows, int n) {
        StringBuilder b = new StringBuilder("|");
        for (String c : cols) b.append(' ').append(cell(c)).append(" |");
        b.append("\n|");
        for (int i = 0; i < cols.size(); i++) b.append(" --- |");
        b.append('\n');
        for (Map<String, Object> r : rows.subList(0, Math.min(n, rows.size()))) {
            b.append('|');
            for (String c : cols) b.append(' ').append(cell(r.get(c))).append(" |");
            b.append('\n');
        }
        return b.toString();
    }
}
`;

import { HOST_JAVA, PIC_JAVA } from './runtime-host';

export function quarkusRuntime(pkg: string): Record<string, string> {
  const dir = `src/main/java/${pkg.replace(/\./g, '/')}/runtime`;
  const sub = (s: string) => s.replace(/__PKG__/g, pkg);
  return {
    [`${dir}/F.java`]: sub(F_JAVA),
    [`${dir}/Csv.java`]: sub(CSV_JAVA),
    [`${dir}/SrcRow.java`]: sub(SRCROW_JAVA),
    [`${dir}/Ops.java`]: sub(OPS_JAVA),
    [`${dir}/RunResult.java`]: sub(RESULT_JAVA),
    [`${dir}/Pic.java`]: sub(PIC_JAVA),
    [`${dir}/Host.java`]: sub(HOST_JAVA),
  };
}
