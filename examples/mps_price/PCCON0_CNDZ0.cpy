      * Flusso pilota controaggiornamento PCCON0GH000 (DOP0PC.TS0G0.CONTAGG.CNDZ0)
      * Da specifica ATE_TWS_PCCON0GH000 v.00, cap. 6 "Tracciato flusso input"
       01  I-DATI.
      * Chiave dell'evento: al cambio identificativo COMMIT o ROLLBACK
           10  I-IDENTIFICATIVO         PIC X(11).
      * Codice rapporto (filiale + categoria + numero)
           10  I-RAP                    PIC X(17).
      * Attributo anagrafico del rapporto (applicabilita' condizione)
           10  I-ATTRIBUTO              PIC X(12).
      * Divisa del rapporto
           10  I-DIVISA                 PIC X(3).
           10  I-ABI                    PIC X(5).
      * '01' = convenzione, '02' = condizione
           10  I-TIPO-RECORD            PIC X(2).
      * 'A' = adesione, 'S' = scollegamento
           10  I-IND-CNV                PIC X.
           10  I-CNV                    PIC X(7).
      * GG.MM.AAAA (data validita' - 1 giorno), default 01.01.1951
           10  I-DATA-DECO-ADE          PIC X(10).
      * GG.MM.AAAA, default 31.12.9999 (in specifica NUM 10: e' una data con i punti)
           10  I-DATA-DECA-ADE          PIC X(10).
           10  I-CDZ                    PIC X(5).
           10  I-DIVISA-CDZ             PIC X(3).
      * 'D' = deroga, 'S' = scollegamento
           10  I-TIPO-OPE-CDZ           PIC X.
      * 'N' = numerica, 'C' = codice
           10  I-TIPO-CDZ               PIC X.
      * 'N' = assoluto, 'P' = parametrato
           10  I-FORMATO-CDZ            PIC X.
      * 'N' = singola, 'C' = regolata, 'R' = regola
           10  I-STRUTTURA-CDZ          PIC X.
      * GG.MM.AAAA (data validita' - 1 giorno), default 01.01.1951
           10  I-DECO-CDZ               PIC X(10).
      * GG.MM.AAAA, default 31.12.9999
           10  I-SCAD-CDZ               PIC X(10).
           10  I-SEGNO-VALORE           PIC X.
           10  I-VALORE                 PIC 9(10)V9(5).
           10  I-CODICE                 PIC X(5).
           10  I-COD-PARAMETRO          PIC X(8).
      * in specifica livello 05: e' un campo di I-DATI come gli altri
           10  I-PERC-PARAMETRO         PIC 9(4)V9(5).
           10  I-IND-SPREAD             PIC X.
           10  I-SEGNO-SPREAD           PIC X.
           10  I-SPREAD                 PIC 9(5)V9(5).
