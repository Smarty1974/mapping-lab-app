/**
 * Runtime Java per PIC e dataset host (EBCDIC, zoned, COMP, COMP-3, COMP-1/2).
 * Stessa semantica di @mapping-lab/cobol: i test generati confrontano i byte prodotti con quelli del laboratorio.
 */

export const PIC_JAVA = String.raw`package __PKG__.runtime;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.RoundingMode;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Clausola PICTURE e funzioni pic(), round_pic(), implied(), fits_pic() del linguaggio delle regole. */
public record Pic(String text, String kind, boolean signed, int intDigits, int scale, int length) {
    private static final Map<String, Pic> CACHE = new ConcurrentHashMap<>();
    private static final Pattern REPEAT = Pattern.compile("(.)\\((\\d+)\\)");
    private static final Pattern NUM = Pattern.compile("^[+-]?(\\d+([.,]\\d*)?|[.,]\\d+)([eE][+-]?\\d+)?$");

    public static Pic parse(String raw) {
        String text = raw.trim().toUpperCase().replaceAll("\\.$", "");
        return CACHE.computeIfAbsent(text, t -> {
            Matcher m = REPEAT.matcher(t);
            StringBuilder sb = new StringBuilder();
            while (m.find()) m.appendReplacement(sb, m.group(1).repeat(Integer.parseInt(m.group(2))));
            m.appendTail(sb);
            String e = sb.toString();
            if (e.matches("[XA9]*[XA][XA9]*")) return new Pic(t, "alpha", false, 0, 0, e.length());
            if (e.matches("S?9*(V9*)?") && e.contains("9")) {
                boolean signed = e.startsWith("S");
                String body = signed ? e.substring(1) : e;
                int v = body.indexOf('V');
                int i = v < 0 ? body.length() : v;
                int d = v < 0 ? 0 : body.length() - v - 1;
                return new Pic(t, "numeric", signed, i, d, i + d);
            }
            if (e.matches("[Z9.,+\\-$*B0/CRD]+")) return new Pic(t, "edited", false, 0, 0, e.length());
            throw new F.EvalException("PIC " + raw + " non riconosciuta");
        });
    }

    public boolean numeric() {
        return kind.equals("numeric");
    }

    /** Numero decimale esatto da String, Double, Long…; null se non è un numero. */
    public static BigDecimal decimal(Object v) {
        if (v == null || v instanceof Boolean) return null;
        if (v instanceof BigDecimal b) return b;
        if (v instanceof Double d) {
            if (d.isNaN() || d.isInfinite()) return null;
            // Stesse cifre di JavaScript (rappresentazione più corta), senza zeri finali né scala negativa.
            BigDecimal b = BigDecimal.valueOf(d).stripTrailingZeros();
            return b.scale() < 0 ? b.setScale(0) : b;
        }
        if (v instanceof Number n) return new BigDecimal(n.toString());
        String s = v.toString().trim();
        if (s.isEmpty() || !NUM.matcher(s).matches()) return null;
        return new BigDecimal(s.contains(".") ? s : s.replace(',', '.'));
    }

    /** Valore adattato alla PIC: decimali troncati (o arrotondati), errore se le cifre intere non bastano. */
    public static Object toPic(Object value, String picText, boolean round) {
        if (value == null || "".equals(value)) return null;
        Pic p = parse(picText);
        if (!p.numeric()) {
            String s = F.toStr(value);
            return s.length() > p.length ? s.substring(0, p.length) : s;
        }
        BigDecimal d = decimal(value);
        if (d == null) throw new F.EvalException("\"" + F.toStr(value) + "\" non è un numero per PIC " + p.text);
        BigDecimal r = d.setScale(p.scale, round ? RoundingMode.HALF_UP : RoundingMode.DOWN);
        p.check(r);
        return r.toPlainString();
    }

    void check(BigDecimal r) {
        if (!signed && r.signum() < 0) throw new F.EvalException(r.toPlainString() + " è negativo ma PIC " + text + " non ha segno");
        BigInteger ip = r.abs().toBigInteger();
        int digits = ip.signum() == 0 ? 0 : ip.toString().length();
        if (digits > intDigits) throw new F.EvalException(r.toPlainString() + " supera " + intDigits + " cifre intere di PIC " + text);
    }

    public static boolean fitsPic(Object value, String picText) {
        if (value == null || "".equals(value)) return true;
        Pic p = parse(picText);
        if (!p.numeric()) return F.toStr(value).length() <= p.length;
        BigDecimal d = decimal(value);
        if (d == null) return false;
        try {
            BigDecimal r = d.setScale(p.scale, RoundingMode.UNNECESSARY);
            p.check(r);
            return true;
        } catch (ArithmeticException | F.EvalException e) {
            return false;
        }
    }

    private static final String OVER_POS = "{ABCDEFGHI";
    private static final String OVER_NEG = "}JKLMNOPQR";

    /** Cifre con virgola implicita da un estratto host in testo ("001234N" → -123.45 con S9(5)V99). */
    public static Object implied(Object value, String picText) {
        if (value == null) return null;
        String s = F.toStr(value).trim();
        if (s.isEmpty()) return null;
        Pic p = parse(picText);
        if (!p.numeric()) throw new F.EvalException("implied: PIC " + p.text + " non è numerica");
        boolean neg = false;
        if (s.startsWith("-") || s.startsWith("+")) {
            neg = s.charAt(0) == '-';
            s = s.substring(1);
        } else if (s.endsWith("-") || s.endsWith("+")) {
            neg = s.endsWith("-");
            s = s.substring(0, s.length() - 1);
        }
        char last = s.charAt(s.length() - 1);
        if (OVER_POS.indexOf(last) >= 0) s = s.substring(0, s.length() - 1) + OVER_POS.indexOf(last);
        else if (OVER_NEG.indexOf(last) >= 0) {
            s = s.substring(0, s.length() - 1) + OVER_NEG.indexOf(last);
            neg = true;
        }
        if (!s.matches("\\d+")) throw new F.EvalException("implied: \"" + F.toStr(value) + "\" non contiene solo cifre");
        if (neg && !p.signed) throw new F.EvalException("implied: valore negativo ma PIC " + p.text + " non ha segno");
        BigDecimal d = new BigDecimal(new BigInteger(s), p.scale);
        return (neg ? d.negate() : d).toPlainString();
    }
}
`;

export const HOST_JAVA = String.raw`package __PKG__.runtime;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Dataset host: record EBCDIC (o file di testo ASCII) descritti da un copybook (zoned, COMP, COMP-3, COMP-1, COMP-2). */
public final class Host {
    private Host() {
    }

    public enum Usage { DISPLAY, BINARY, PACKED, FLOAT4, FLOAT8 }

    /** Campo elementare del tracciato (calcolato dal copybook al momento della generazione). */
    public record Field(String column, String name, int offset, int size, Usage usage, Pic pic, boolean signSeparate, boolean signLeading, boolean filler, boolean redefines) {
    }

    public record Layout(String name, int recordLength, List<Field> fields) {
    }

    /**
     * Code page (256 caratteri: EBCDIC per i dataset in binario, ASCII per i file di testo), formato dei record
     * ("fixed", "variable" con RDW, "lines" = una riga di testo per record), COMP-1/2 in IEEE invece che IBM,
     * arrotondamento in scrittura.
     */
    public static final class Options {
        final char[] table;
        final Map<Character, Integer> encode = new HashMap<>();
        public final String encoding;
        public final boolean variable;
        public final boolean lines;
        public final boolean utf8;
        public final boolean ebcdic;
        public final byte space;
        public final boolean ieee;
        public final boolean round;
        /** display_pic_always_string: i numeri DISPLAY restano testo con tutte le cifre ("00123"). */
        public final boolean displayText;

        public Options(String encoding, char[] table, String record, boolean ieee, boolean round) {
            this(encoding, table, record, ieee, round, false);
        }

        public Options(String encoding, char[] table, String record, boolean ieee, boolean round, boolean displayText) {
            this.encoding = encoding;
            this.table = table;
            for (int b = 255; b >= 0; b--) encode.put(table[b], b);
            this.variable = "variable".equals(record);
            this.lines = "lines".equals(record);
            this.utf8 = "utf-8".equals(encoding);
            this.ebcdic = table[0x40] == ' ';
            this.space = (byte) (ebcdic ? 0x40 : 0x20);
            this.ieee = ieee;
            this.round = round;
            this.displayText = displayText;
        }
    }

    // ───────────── lettura ─────────────

    public static Object decode(byte[] rec, Field f, Options o) {
        if (f.offset + f.size > rec.length) throw new F.EvalException("record troppo corto");
        switch (f.usage) {
            case FLOAT4:
            case FLOAT8:
                return o.ieee ? readIeee(rec, f) : readHfp(rec, f);
            case PACKED:
                return readPacked(rec, f);
            case BINARY:
                return readBinary(rec, f);
            default:
                if (f.pic == null || !f.pic.numeric()) {
                    StringBuilder sb = new StringBuilder();
                    for (int i = f.offset; i < f.offset + f.size; i++) sb.append(o.table[rec[i] & 0xFF]);
                    String s = sb.toString().replaceAll("[\\s\\u0000]+$", "");
                    return s.isEmpty() ? null : s;
                }
                return readZoned(rec, f, o);
        }
    }

    private static String scaled(BigInteger v, int scale) {
        return new BigDecimal(v, scale).toPlainString();
    }

    private static Object readZoned(byte[] rec, Field f, Options o) {
        boolean empty = true;
        for (int i = f.offset; i < f.offset + f.size; i++) if (rec[i] != o.space && rec[i] != 0) empty = false;
        if (empty) return null;
        if (!o.ebcdic) return readZonedText(rec, f, o);
        int from = f.offset;
        int len = f.size;
        boolean neg = false;
        if (f.pic.signed() && f.signSeparate) {
            char ch = o.table[rec[f.signLeading ? from : from + len - 1] & 0xFF];
            if (ch != '+' && ch != '-') throw new F.EvalException("segno separato non valido");
            neg = ch == '-';
            if (f.signLeading) from++;
            len--;
        }
        StringBuilder digits = new StringBuilder();
        for (int i = 0; i < len; i++) {
            int b = rec[from + i] & 0xFF;
            int d = b & 0x0F;
            if (d > 9) throw new F.EvalException("cifra zoned non valida");
            boolean signHere = f.pic.signed() && !f.signSeparate && (f.signLeading ? i == 0 : i == len - 1);
            int zone = b >> 4;
            if (signHere) {
                if (zone == 0xD || zone == 0xB) neg = true;
                else if (zone != 0xC && zone != 0xF && zone != 0xA && zone != 0xE) throw new F.EvalException("zona di segno non valida");
            } else if (zone != 0xF) throw new F.EvalException("zona non numerica");
            digits.append(d);
        }
        if (o.displayText) return zonedText(digits.toString(), neg, f.pic.scale());
        BigInteger v = new BigInteger(digits.toString());
        return scaled(neg ? v.negate() : v, f.pic.scale());
    }

    /** Cifre così come sono, con il punto dei decimali e il meno se negativo (come il laboratorio). */
    private static String zonedText(String digits, boolean neg, int scale) {
        String body = scale > 0
                ? (digits.length() > scale ? digits.substring(0, digits.length() - scale) : "0") + "." + "0".repeat(Math.max(0, scale - digits.length())) + digits.substring(Math.max(0, digits.length() - scale))
                : digits;
        return neg && digits.chars().anyMatch(c -> c >= '1' && c <= '9') ? "-" + body : body;
    }

    private static final String OVERPUNCH_POS = "{ABCDEFGHI";
    private static final String OVERPUNCH_NEG = "}JKLMNOPQR";

    /** Zoned in un file di testo: cifre, segno sovrapposto "{" "A"–"I" (+) e "}" "J"–"R" (−), oppure "p"–"y" (−). */
    private static Object readZonedText(byte[] rec, Field f, Options o) {
        StringBuilder t = new StringBuilder();
        for (int i = f.offset; i < f.offset + f.size; i++) t.append(o.table[rec[i] & 0xFF]);
        String text = t.toString();
        boolean neg = false;
        if (f.pic.signed() && f.signSeparate) {
            char ch = f.signLeading ? text.charAt(0) : text.charAt(text.length() - 1);
            if (ch != '+' && ch != '-') throw new F.EvalException("segno separato non valido");
            neg = ch == '-';
            text = f.signLeading ? text.substring(1) : text.substring(0, text.length() - 1);
        }
        StringBuilder digits = new StringBuilder();
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            boolean signHere = f.pic.signed() && !f.signSeparate && (f.signLeading ? i == 0 : i == text.length() - 1);
            if (ch >= '0' && ch <= '9') digits.append(ch);
            else if (signHere && OVERPUNCH_POS.indexOf(ch) >= 0) digits.append(OVERPUNCH_POS.indexOf(ch));
            else if (signHere && OVERPUNCH_NEG.indexOf(ch) >= 0) {
                digits.append(OVERPUNCH_NEG.indexOf(ch));
                neg = true;
            } else if (signHere && ch >= 'p' && ch <= 'y') {
                digits.append(ch - 'p');
                neg = true;
            } else throw new F.EvalException(ch == ' ' ? "spazi in un campo numerico" : "carattere \"" + ch + "\" non numerico");
        }
        if (o.displayText) return zonedText(digits.toString(), neg, f.pic.scale());
        BigInteger v = new BigInteger(digits.toString());
        return scaled(neg ? v.negate() : v, f.pic.scale());
    }

    private static Object readPacked(byte[] rec, Field f) {
        StringBuilder digits = new StringBuilder();
        boolean neg = false;
        for (int i = 0; i < f.size; i++) {
            int b = rec[f.offset + i] & 0xFF;
            int hi = b >> 4;
            int lo = b & 0x0F;
            if (hi > 9) throw new F.EvalException("nibble packed non valido");
            digits.append(hi);
            if (i < f.size - 1) {
                if (lo > 9) throw new F.EvalException("nibble packed non valido");
                digits.append(lo);
            } else if (lo == 0xD || lo == 0xB) neg = true;
            else if (lo != 0xC && lo != 0xF && lo != 0xA && lo != 0xE) throw new F.EvalException("segno packed non valido");
        }
        BigInteger v = new BigInteger(digits.toString());
        return scaled(neg ? v.negate() : v, f.pic.scale());
    }

    private static Object readBinary(byte[] rec, Field f) {
        byte[] b = new byte[f.size];
        System.arraycopy(rec, f.offset, b, 0, f.size);
        BigInteger v = f.pic != null && f.pic.signed() ? new BigInteger(b) : new BigInteger(1, b);
        return scaled(v, f.pic == null ? 0 : f.pic.scale());
    }

    private static Object readHfp(byte[] rec, Field f) {
        int b0 = rec[f.offset] & 0xFF;
        BigInteger mant = BigInteger.ZERO;
        for (int i = 1; i < f.size; i++) mant = mant.shiftLeft(8).or(BigInteger.valueOf(rec[f.offset + i] & 0xFF));
        if (mant.signum() == 0) return 0.0;
        int exp = (b0 & 0x7F) - 64;
        int bits = (f.size - 1) * 8;
        double v = mant.doubleValue() * Math.pow(2, -bits) * Math.pow(16, exp);
        return (b0 & 0x80) != 0 ? -v : v;
    }

    private static Object readIeee(byte[] rec, Field f) {
        java.nio.ByteBuffer bb = java.nio.ByteBuffer.wrap(rec, f.offset, f.size);
        return f.size == 4 ? (double) bb.getFloat() : bb.getDouble();
    }

    /** Divide in record (fissi o con RDW) e decodifica ogni campo; un campo illeggibile vale null e va negli avvisi. */
    public static List<Map<String, Object>> decodeAll(byte[] data, Layout l, Options o, List<String> warnings) {
        List<byte[]> records = new ArrayList<>();
        if (o.lines) {
            records = splitLines(data, l, o, warnings);
        } else if (o.variable) {
            int p = 0;
            while (p + 4 <= data.length) {
                int len = ((data[p] & 0xFF) << 8) | (data[p + 1] & 0xFF);
                if (len < 4 || p + len > data.length) {
                    warnings.add("RDW non valido all'offset " + p);
                    break;
                }
                byte[] r = new byte[len - 4];
                System.arraycopy(data, p + 4, r, 0, len - 4);
                records.add(r);
                p += len;
            }
        } else {
            int n = data.length / l.recordLength();
            for (int i = 0; i < n; i++) {
                byte[] r = new byte[l.recordLength()];
                System.arraycopy(data, i * l.recordLength(), r, 0, l.recordLength());
                records.add(r);
            }
            if (data.length % l.recordLength() != 0) warnings.add((data.length % l.recordLength()) + " byte finali non formano un record completo");
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        int r = 0;
        for (byte[] rec : records) {
            r++;
            Map<String, Object> row = new LinkedHashMap<>();
            for (Field f : l.fields()) {
                if (f.filler()) continue;
                try {
                    row.put(f.column(), decode(rec, f, o));
                } catch (F.EvalException e) {
                    row.put(f.column(), null);
                    if (warnings.size() < 50) warnings.add("record " + r + " " + f.column() + ": " + e.getMessage());
                }
            }
            rows.add(row);
        }
        return rows;
    }

    /** Una riga per record: LF (con o senza CR) o, in EBCDIC, NL 0x15 / LF 0x25; righe corte completate con spazi. */
    private static List<byte[]> splitLines(byte[] data, Layout l, Options o, List<String> warnings) {
        List<byte[]> lines = new ArrayList<>();
        if (o.utf8) {
            String text = new String(data, java.nio.charset.StandardCharsets.UTF_8);
            if (text.startsWith("\uFEFF")) text = text.substring(1);
            for (String line : text.split("\r?\n", -1)) {
                byte[] b = new byte[line.length()];
                for (int i = 0; i < line.length(); i++) {
                    Integer c = o.encode.get(line.charAt(i));
                    b[i] = (byte) (int) (c == null ? '?' : c);
                }
                lines.add(b);
            }
        } else {
            int start = 0;
            for (int i = 0; i <= data.length; i++) {
                boolean sep = i < data.length && (o.ebcdic ? (data[i] == 0x15 || data[i] == 0x25) : data[i] == 0x0A);
                if (i == data.length || sep) {
                    int end = i;
                    if (!o.ebcdic && end > start && data[end - 1] == 0x0D) end--;
                    lines.add(java.util.Arrays.copyOfRange(data, start, end));
                    start = i + 1;
                }
            }
        }
        while (!lines.isEmpty() && lines.get(lines.size() - 1).length == 0) lines.remove(lines.size() - 1);
        List<byte[]> records = new ArrayList<>();
        int shorter = 0;
        int longer = 0;
        for (byte[] line : lines) {
            if (line.length == l.recordLength()) {
                records.add(line);
                continue;
            }
            byte[] rec = new byte[l.recordLength()];
            java.util.Arrays.fill(rec, o.space);
            System.arraycopy(line, 0, rec, 0, Math.min(line.length, rec.length));
            if (line.length < rec.length) shorter++;
            else longer++;
            records.add(rec);
        }
        if (shorter > 0) warnings.add(shorter + " righe più corte di " + l.recordLength() + " caratteri: completate con spazi");
        if (longer > 0) warnings.add(longer + " righe più lunghe di " + l.recordLength() + " caratteri: tagliate");
        return records;
    }

    // ───────────── scrittura ─────────────

    /** Scrive un valore; F.EvalException se non è rappresentabile. */
    public static void encode(byte[] rec, Field f, Object value, Options o) {
        if (f.usage == Usage.FLOAT4 || f.usage == Usage.FLOAT8) {
            BigDecimal bd = value == null || "".equals(value) ? BigDecimal.ZERO : Pic.decimal(value);
            if (bd == null) throw new F.EvalException(f.name() + ": \"" + F.toStr(value) + "\" non è un numero");
            double n = bd.doubleValue();
            if (o.ieee) {
                java.nio.ByteBuffer bb = java.nio.ByteBuffer.wrap(rec, f.offset, f.size);
                if (f.size == 4) bb.putFloat((float) n);
                else bb.putDouble(n);
            } else writeHfp(rec, f, n);
            return;
        }
        if (f.pic == null || !f.pic.numeric()) {
            String s = value == null ? "" : F.toStr(value);
            for (int i = 0; i < f.size; i++) {
                if (i >= s.length()) rec[f.offset + i] = o.space;
                else {
                    Integer b = o.encode.get(s.charAt(i));
                    if (b == null) throw new F.EvalException(f.name() + ": carattere \"" + s.charAt(i) + "\" non presente in " + o.encoding);
                    rec[f.offset + i] = (byte) (int) b;
                }
            }
            return;
        }
        BigDecimal d = value == null || "".equals(value) ? BigDecimal.ZERO : Pic.decimal(value);
        if (d == null) throw new F.EvalException(f.name() + ": \"" + F.toStr(value) + "\" non è un numero per PIC " + f.pic.text());
        d = d.setScale(f.pic.scale(), o.round ? RoundingMode.HALF_UP : RoundingMode.DOWN);
        if (d.signum() < 0 && !f.pic.signed()) throw new F.EvalException(f.name() + ": " + d.toPlainString() + " è negativo ma PIC " + f.pic.text() + " non ha segno");
        BigInteger unscaled = d.unscaledValue();
        String digits = unscaled.abs().toString();
        int total = f.pic.intDigits() + f.pic.scale();
        BigInteger ip = d.abs().toBigInteger();
        if ((ip.signum() == 0 ? 0 : ip.toString().length()) > f.pic.intDigits())
            throw new F.EvalException(f.name() + ": " + d.toPlainString() + " supera le " + f.pic.intDigits() + " cifre intere di PIC " + f.pic.text());
        digits = "0".repeat(Math.max(0, total - digits.length())) + digits;
        boolean neg = unscaled.signum() < 0;
        switch (f.usage) {
            case PACKED -> {
                int nibbles = f.size * 2 - 1;
                String ds = "0".repeat(Math.max(0, nibbles - digits.length())) + digits;
                int sign = f.pic.signed() ? (neg ? 0xD : 0xC) : 0xF;
                for (int i = 0; i < f.size; i++) {
                    int hi = ds.charAt(i * 2) - '0';
                    int lo = i == f.size - 1 ? sign : ds.charAt(i * 2 + 1) - '0';
                    rec[f.offset + i] = (byte) ((hi << 4) | lo);
                }
            }
            case BINARY -> {
                byte[] b = unscaled.toByteArray();
                byte fill = (byte) (unscaled.signum() < 0 ? 0xFF : 0x00);
                for (int i = 0; i < f.size; i++) {
                    int src = b.length - f.size + i;
                    rec[f.offset + i] = src < 0 ? fill : b[src];
                }
            }
            default -> {
                int o2 = f.offset;
                int len = f.size;
                if (f.pic.signed() && f.signSeparate) {
                    byte sign = (byte) (int) o.encode.get(neg ? '-' : '+');
                    if (f.signLeading) {
                        rec[o2] = sign;
                        o2++;
                    } else rec[o2 + len - 1] = sign;
                    len--;
                }
                for (int i = 0; i < len; i++) {
                    int dgt = digits.charAt(i) - '0';
                    boolean signHere = f.pic.signed() && !f.signSeparate && (f.signLeading ? i == 0 : i == len - 1);
                    if (!o.ebcdic) {
                        rec[o2 + i] = (byte) (signHere ? (neg ? OVERPUNCH_NEG : OVERPUNCH_POS).charAt(dgt) : '0' + dgt);
                        continue;
                    }
                    int zone = signHere ? (neg ? 0xD : 0xC) : 0xF;
                    rec[o2 + i] = (byte) ((zone << 4) | dgt);
                }
            }
        }
    }

    private static void writeHfp(byte[] rec, Field f, double n) {
        for (int i = 0; i < f.size; i++) rec[f.offset + i] = 0;
        if (n == 0) return;
        boolean neg = n < 0;
        double a = Math.abs(n);
        int e = 0;
        while (a >= 1) {
            a /= 16;
            e++;
        }
        while (a < 1.0 / 16) {
            a *= 16;
            e--;
        }
        int bits = (f.size - 1) * 8;
        BigInteger mant = new BigDecimal(a).multiply(new BigDecimal(BigInteger.ONE.shiftLeft(bits))).setScale(0, RoundingMode.HALF_UP).toBigInteger();
        if (mant.bitLength() > bits) {
            mant = mant.shiftRight(4);
            e++;
        }
        if (e + 64 < 0 || e + 64 > 127) throw new F.EvalException(f.name() + ": " + n + " fuori dall'intervallo della virgola mobile IBM");
        rec[f.offset] = (byte) ((neg ? 0x80 : 0) | (e + 64));
        for (int i = f.size - 1; i >= 1; i--) {
            rec[f.offset + i] = (byte) mant.and(BigInteger.valueOf(0xFF)).intValue();
            mant = mant.shiftRight(8);
        }
    }

    public record RowError(int row, List<String> messages) {
    }

    public record Encoded(byte[] bytes, int records, List<RowError> errors) {
    }

    private static String key(String s) {
        return s.toUpperCase().replace('-', '_');
    }

    /** Scrive le righe nel tracciato: colonne abbinate ai campi per nome; le righe con un campo non rappresentabile non vengono scritte. */
    public static Encoded encodeAll(List<Map<String, Object>> rows, Layout l, Options o) {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        List<RowError> errors = new ArrayList<>();
        int written = 0;
        for (int r = 0; r < rows.size(); r++) {
            Map<String, Object> row = rows.get(r);
            Map<String, Object> byKey = new HashMap<>();
            row.forEach((k, v) -> byKey.put(key(k), v));
            byte[] rec = new byte[l.recordLength()];
            java.util.Arrays.fill(rec, o.space);
            List<String> messages = new ArrayList<>();
            for (Field f : l.fields()) {
                if (f.redefines()) continue;
                Object v = f.filler() ? null : byKey.get(key(f.column()));
                try {
                    encode(rec, f, v, o);
                } catch (F.EvalException e) {
                    messages.add(e.getMessage());
                }
            }
            if (!messages.isEmpty()) {
                errors.add(new RowError(r, messages));
                continue;
            }
            if (o.variable) {
                int len = rec.length + 4;
                out.write(len >> 8);
                out.write(len & 0xFF);
                out.write(0);
                out.write(0);
            }
            if (o.lines && o.utf8) {
                StringBuilder sb = new StringBuilder();
                for (byte b : rec) sb.append(o.table[b & 0xFF]);
                out.writeBytes(sb.append('\n').toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            } else {
                out.writeBytes(rec);
                if (o.lines) out.write(o.ebcdic ? 0x15 : 0x0A);
            }
            written++;
        }
        return new Encoded(out.toByteArray(), written, errors);
    }
}
`;
