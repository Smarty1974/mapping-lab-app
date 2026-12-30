      * PCCON0GH000 - flusso pilota di controaggiornamento (CNDZ0)
      * DOP0PC.TS0G0.CONTAGG.CNDZ0 - ATE_TWS_PCCON0GH000 v.00, cap. 6
      * Prefisso :X--: da sostituire con COPY ... REPLACING
      * ==:X--:== BY ==XX-== (nel laboratorio il prefisso si ignora).
      * Lunghezza record: 160 byte.
       01  :X--:I-DATI.
      * Codice identificativo
      *   Chiave dell'evento: al cambio COMMIT/ROLLBACK
           10  :X--:I-IDENTIFICATIVO       PIC X(11).
      * Codice rapporto
           10  :X--:I-RAP                  PIC X(17).
      * Codice attributo
           10  :X--:I-ATTRIBUTO            PIC X(12).
      * Codice divisa
           10  :X--:I-DIVISA               PIC X(03).
      * Codice ABI
           10  :X--:I-ABI                  PIC X(05).
      * Tipo record
      *   '01' = Convenzione
      *   '02' = Condizione
           10  :X--:I-TIPO-RECORD          PIC X(02).
      * Indicatore convenzione
      *   'A' = Adesione
      *   'S' = Scollegamento
           10  :X--:I-IND-CNV              PIC X(01).
      * Codice convenzione
           10  :X--:I-CNV                  PIC X(07).
      * Data decorrenza GG.MM.AAAA
      *   Data validita' - 1 giorno
      *   Default = 01.01.1951
           10  :X--:I-DATA-DECO-ADE        PIC X(10).
      * Data scadenza GG.MM.AAAA
      *   Default = 31.12.9999
      *   (NUM 10 nel documento: data con i punti -> X)
           10  :X--:I-DATA-DECA-ADE        PIC X(10).
      * Codice condizione
           10  :X--:I-CDZ                  PIC X(05).
      * Divisa condizione
           10  :X--:I-DIVISA-CDZ           PIC X(03).
      * Tipo operativita'
      *   'D' = deroga
      *   'S' = scollegamento
           10  :X--:I-TIPO-OPE-CDZ         PIC X(01).
      * Tipo condizione
      *   'N' = numerica
      *   'C' = codice
           10  :X--:I-TIPO-CDZ             PIC X(01).
      * Formato condizione
      *   'N' = assoluto
      *   'P' = parametrato
           10  :X--:I-FORMATO-CDZ          PIC X(01).
      * Struttura condizione
      *   'N' = singola
      *   'C' = regolata
      *   'R' = regola
           10  :X--:I-STRUTTURA-CDZ        PIC X(01).
      * Data decorrenza cdz GG.MM.AAAA
      *   Data validita' - 1 giorno
      *   Default = 01.01.1951
           10  :X--:I-DECO-CDZ             PIC X(10).
      * Data scadenza cdz GG.MM.AAAA
      *   Default = 31.12.9999
           10  :X--:I-SCAD-CDZ             PIC X(10).
      * Segno valore cdz
      *   '+' '-' default = '+'
           10  :X--:I-SEGNO-VALORE         PIC X(01).
      * Valore numerico cdz
      *   Default = zero
           10  :X--:I-VALORE               PIC 9(10)V9(05).
      * Valore codice cdz
      *   Default = spazi
           10  :X--:I-CODICE               PIC X(05).
      * Codice cdz parametro
      *   Default = spazi
      *   (I-COD_PARAMETRO nel documento)
           10  :X--:I-COD-PARAMETRO        PIC X(08).
      * Percentuale di applicazione del parametro
      *   Default = zero
      *   (livello 05 nel documento)
           10  :X--:I-PERC-PARAMETRO       PIC 9(04)V9(05).
      * Indicatore presenza spread
      *   'N' = spread non significativo
      *   'S' = spread significativo
      *   Default = 'N'
           10  :X--:I-IND-SPREAD           PIC X(01).
      * Segno valore spread
      *   '+' '-' Default = '+'
           10  :X--:I-SEGNO-SPREAD         PIC X(01).
      * Valore spread
      *   Default = zero
           10  :X--:I-SPREAD               PIC 9(05)V9(05).
