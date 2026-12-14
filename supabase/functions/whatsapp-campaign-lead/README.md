# whatsapp-campaign-lead

Il gestionale invia al CRM le risposte qualificate, le richieste di stop e le discovery Calendly dei destinatari delle campagne. La funzione aggiorna la scheda e registra gli eventi in `lead_activities`.

**Non attivare il modulo WhatsApp del CRM** (`sequence-runner`, `sequence-webhook`, secret `SEQUENCE_META_*`) sul numero **+39 334 849 6487** o sulla stessa app Meta del gestionale. Il webhook è uno solo e lo usa il gestionale. Le due integrazioni si sottrarrebbero i messaggi.

## Contratto

`POST /functions/v1/whatsapp-campaign-lead` con `Content-Type: application/json` e `Authorization: Bearer <segreto>`. Chiamata da server a server, senza CORS.

- `evento` ammette `risposta`, `pulsante`, `prenotazione`, `prenotazione_annullata` e `stop`.
- `id_evento` è una stringa stabile da 1 a 200 caratteri. Usare un ID opaco con prefisso `wa:`, `manuale:` o `calendly:`, senza dati personali. I log di errore includono solo l'ID e il codice dell'errore.
- `telefono` è una stringa da 9 a 15 cifre dopo la pulizia. Inviare preferibilmente il prefisso internazionale. Per i nuovi lead, 9 o 10 cifre che iniziano per 0 o 3 senza `+` o `00` sono interpretate come numero italiano.
- `quando` indica la data dell'evento in formato ISO 8601 con fuso orario. È obbligatoria per Calendly. Per gli altri eventi il valore predefinito è l’ora di ricezione.
- I testi facoltativi accettano anche `null`. I limiti sono 200 caratteri per `nome`, 150 per `citta`, 250 per `campagna` e `trattamento`, 2000 per `testo` e 2048 per `link_conversazione`.
- Per `prenotazione` e `prenotazione_annullata` serve l'oggetto `prenotazione` con `inizio` ISO con fuso. Sono facoltativi `fine` nello stesso formato e `link` fino a 2048 caratteri. Negli altri casi omettere l'oggetto o inviare `null`.

| Evento | Nuovo lead | Lead esistente | Attività |
| --- | --- | --- | --- |
| risposta | SETTING | Azione adesso¹ | whatsapp_reply |
| pulsante | SETTING | Azione adesso¹ | whatsapp_button |
| prenotazione | DISCOVERY | Solo avanzamento a DISCOVERY nella sua pipeline | discovery_booked |
| prenotazione_annullata | Nessuna creazione | Fase invariata, ricalcolo della scadenza associata | discovery_cancelled |
| stop | Nessuna scrittura | `do_not_contact = true`, fase invariata | whatsapp_stop |

¹ Per risposte e pulsanti su lead esistenti, la funzione aggiorna `next_action_at` salvo DISCOVERY, CLOSED, Non in target o `do_not_contact`. Quando aggiorna questo campo, imposta anche `next_action_date` a oggi solo se la data è vuota o futura e il lead non ha task aperti. Le scadenze di oggi o già passate restano invariate.

Per i nuovi lead senza identificativo Calendly, `next_action_at` indica l'istante di ricezione e `next_action_date` il giorno corrispondente a Roma (`YYYY-MM-DD`, fuso `Europe/Rome`).

Come in `src/leadWork.ts`, un task è aperto se `completed_at` è nullo e `appointment_status` è nullo o diverso da `cancelled`, `held` e `no_show`. Per le risposte con task aperti la funzione lascia invariata `next_action_date`. Accede a `sales_tasks` solo in lettura.

I nuovi lead senza identificativo Calendly entrano in cima alla fase nella pipeline Senza cauzione, con fonte “WhatsApp a freddo” e `tags` nullo. `assigned_to` riprende l'unico nome non vuoto usato dai lead del cliente. Se i nomi sono più di uno o mancano, resta nullo. L'attività conserva il corpo pulito in `details`. `created_by` è nullo, quindi con la policy di `upgrade_sales_control.sql` un venditore che vede solo le proprie attività potrebbe non vederla.

## Discovery Calendly

Il gestionale verifica la firma, filtra il tipo Discovery e i destinatari della campagna, poi invia il corpo normalizzato. Solo le risposte con interesse esplicito entrano in SETTING. Il CRM non riceve il webhook Calendly grezzo né il token. Il campo `telefono` identifica il destinatario WhatsApp. Il campo `telefono_calendly` resta separato.

| Consegna | Evento CRM | id_evento | quando |
| --- | --- | --- | --- |
| invitee.created | prenotazione | `calendly:<invitee_uuid>` | `payload.created_at` |
| invitee.canceled | prenotazione_annullata | `calendly:<invitee_uuid>:canceled` | `payload.cancellation.created_at` o data della consegna |

Dentro `prenotazione` inviare `inizio`, `fine`, `link` (Google Meet o null), `invitee_uuid`, `invitee_uri`, `scheduled_event_uuid`, `scheduled_event_uri`, `event_type_uri`, `nome_prenotante`, `email`, `telefono_calendly`, `centro_calendly`, `utm` (source, medium, campaign, content, term con prefisso `utm_`), `rescheduled` booleano, `old_invitee`, `new_invitee`, `annullata_da` (host, invitee o null), `motivo_annullamento` e `riconosciuto_da` (telefono o nome_centro). I riferimenti agli invitati sono URI API completi oppure null. La funzione conserva solo link Meet HTTPS validi. Un link Zoom, un URL di gestione o un valore non valido diventa `null` e la prenotazione prosegue. Omettere i link per annullare o riprogrammare. Gli esempi sintetici sono in `tests/calendly-discovery.test.mjs`.

La RPC `receive_calendly_discovery` è riservata alla service role. Un lock per cliente e una transazione proteggono registro, scheda e attività. Una prenotazione attiva e futura crea la scheda in DISCOVERY con assegnatario Titolare. Per una scheda esistente valgono le regole di `sync_calendar_lead_stage`, con una sola eccezione. La RPC Calendly riapre anche LOST in DISCOVERY nella stessa pipeline, azzera `lost_reason` e porta la scheda in cima alla fase. CLOSING, CLOSED e NON IN TARGET restano invariati. Il motivo dello spostamento è “Discovery prenotata su Calendly”. Le regole di Google restano invariate. Più lead con lo stesso telefono bloccano la creazione e richiedono verifica. La prossima azione segue la prima discovery Calendly futura attiva, in ora di Roma.

La chiave privata del registro `calendly_discoveries` è la coppia cliente e invitato. Creazione e disdetta sono salvate separatamente. Una disdetta senza scheda resta nel registro e impedisce la creazione tardiva di un lead. Lo spostamento collega i due inviti con `replaced_by`, indipendentemente dall’ordine. Le attività originali restano nello storico con `details.calendly_inactive`. Una disdetta non riapre SETTING e modifica la scadenza solo quando corrisponde ancora alla call e non ci sono altre attività aperte da proteggere. Se c’è un’altra discovery attiva, anche classificata a mano su Google, vale la prima data futura. In assenza di altre call, una disdetta definitiva imposta `next_action_at` all’istante corrente e `next_action_date` a oggi in Europe/Rome. La scheda rimane tra i richiami di oggi. Durante uno spostamento, se la notifica del nuovo invito non è ancora arrivata, la scheda conserva la scadenza precedente senza generare un richiamo provvisorio. Vengono esclusi solo appuntamenti Google pendenti riconosciuti. Gli esiti registrati restano intatti.

Il calendario del titolare riconcilia la settimana visibile al caricamento e all’aggiornamento. Ogni due minuti e al ritorno nella scheda, il refresh in background mantiene la griglia visibile e sostituisce i dati insieme quando Google e CRM hanno risposto. In caso di errore mantiene i dati precedenti e mostra un avviso. Il refresh si sospende durante la modifica o la consultazione di un evento. Legge al massimo 500 prenotazioni per settimana e si ferma con un avviso se la risposta supera il limite. Richiede lo stesso istante e un ID Calendly o un contatto univoco. I casi dubbi e quelli riconosciuti dal solo nome del centro richiedono conferma nella scheda di conversione. La RPC `link_calendly_google` registra una discovery commerciale tramite `save_google_sale` o collega una discovery pendente senza lead. Non crea task o eventi Google. Il rosa e i dettagli usano la normale scheda commerciale.

Nei KPI complessivi e nel resoconto, un abbinamento per ID vendita o per lead e istante univoci usa la data di prenotazione dell’attività e l’esito di Google. Una discovery Google con `excluded` semplice rimane fuori dai conteggi. Se la prima riga della nota è `[Calendario · Disdetta]` o `[Calendario · Rimandato · data da definire]`, rimane una prenotazione, senza aggiungere una call prevista, svolta o un no-show. Senza data futura non appare nella previsione.

La RPC aggiorna soltanto le discovery Google ancora `pending`. Per una disdetta definitiva antepone `[Calendario · Disdetta]` alla nota originale. In caso di spostamento, identificato da `replaced_by` o da `rescheduled` nel webhook, applica `excluded` semplice al vecchio evento. La nuova prenotazione prende il suo posto. Gli esiti inseriti a mano restano invariati.

### Discovery rimandata a mano

La sostituzione si applica sia a `rescheduled` con una data di richiamo sia a `postponed` senza data. Quando il lead riprenota, lo storico conserva esito e nota. La previsione e i richiami in home smettono di mostrare la vecchia scadenza. I KPI e il resoconto giornaliero contano solo la nuova prenotazione, alla data in cui è stata effettuata. Fino alla classificazione dell’evento Google, la previsione usa l’orario del nuovo invito Calendly.

Il confronto avviene prima dei filtri per data e origine. Il CRM cerca i riferimenti tra gli inviti dello stesso cliente e lead, anche nelle attività disattivate. Senza riferimenti utilizzabili, serve una sola discovery rimandata compatibile e una nuova prenotazione effettuata dopo l’orario della call originale. Se ci sono più candidati o identificativi discordanti, il CRM conserva gli eventi distinti. Il filtro opera in lettura e lascia invariati i dati originali.

### Recupero all’attivazione

Dopo aver creato l’iscrizione, il gestionale rilegge le discovery dei 30 giorni precedenti e quelle future. Invia entrambe le consegne anche quando la disdetta è arrivata per prima. Usare il contratto completo e gli ID originali, senza inserimenti manuali di attività. La chiave dell’invitato e il tipo di consegna rendono ripetibile il recupero anche in presenza del webhook.

Il CRM confronta `prenotazione.inizio` con l’ora di ricezione. Per una call già iniziata conserva l’attività su una scheda esistente con `details.calendly_historical = true`. La fase e la scadenza rimangono invariate. Il calendario consente solo la conferma manuale di questi abbinamenti, perché il salvataggio automatico Google attiverebbe il trigger di avanzamento. Se manca il lead, l’invito storico rimane nel registro privato con `lead_id` nullo. Non crea schede arretrate e non alimenta i KPI delle attività senza lead.

## Risposte e tentativi successivi

- HTTP 200 restituisce `{ok:true, lead_id, nuovo}`. Un duplicato aggiunge `duplicato:true` e restituisce `nuovo:false`. Uno stop senza lead restituisce `{ok:true, lead_id:null, nuovo:false}`.
- Gli errori restituiscono `{ok:false, errore}`. Si usa 400 per dati non validi, 401 per autenticazione fallita, 405 per altri metodi, 503 se manca il secret e 500 per errori interni.
- Ripetere lo stesso corpo e lo stesso ID dopo un timeout o un errore temporaneo. L'indice unico su `(client_id, event_key)` protegge la chiave `whatsapp:<id_evento>`. Solo per il vecchio contratto senza identità Calendly, lead e attività sono scritture separate. Se la seconda fallisce, il tentativo successivo può aggiornare di nuovo `next_action_at` e restituire `nuovo:false` per un lead già creato. Un aggiornamento concorrente della scheda può produrre 500 per consentire un nuovo tentativo.

## Verifica e pubblicazione

Controlli offline dalla radice del progetto

```sh
node --test tests/*.test.mjs
deno check --cached-only --no-lock --node-modules-dir=none supabase/functions/whatsapp-campaign-lead/index.ts
npm run build
```

Dopo autorizzazione, provare su un database di test le due sequenze di spostamento, la doppia consegna, la disdetta prima della creazione, il richiamo dopo la disdetta, la riapertura di LOST con il motivo corretto, le fasi protette, il recupero storico e la concorrenza con la classificazione manuale. I test Node simulano la RPC e non eseguono SQL.

1. Verificare che siano presenti gli indici di `upgrade_event_key_index_fix.sql`, `save_google_sale`, `sync_calendar_lead_stage` e le colonne del gestionale elencate sotto. Applicare `supabase/upgrade_calendly_discovery.sql` al CRM.
2. Pubblicare la funzione con la configurazione sotto e il frontend CRM aggiornato.
3. Applicare la modifica della coda del gestionale e pubblicare il gestionale.
4. Verificare i payload reali e l’URI del tipo Discovery. Attivare una sola iscrizione Calendly per creazione e disdetta, controllare il recupero automatico e verificare una prenotazione di prova con conteggio unico.

Usare lo stesso valore riservato per `WHATSAPP_CAMPAIGN_SECRET` su Supabase CRM e `CRM_EVENTI_SEGRETO` su Vercel Production del gestionale. Impostare `CRM_EVENTI_URL` sul percorso HTTPS della funzione e ripubblicare il gestionale dopo le modifiche. Non inserirlo nel frontend, nel codice o in chat. La funzione usa `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` del CRM. Senza secret risponde 503 con `{"ok":false,"errore":"non configurata"}`.

Controlli di sola lettura sullo schema di destinazione

```sql
select pg_get_functiondef(tgfoid)
from pg_trigger
where tgrelid = 'public.leads'::regclass and tgname = 'trg_log_stage_change';

select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'leads'
  and column_name in ('campaign_name', 'treatment', 'next_action_at', 'next_action_date', 'do_not_contact', 'lost_reason');
```

Dalla cartella del CRM collegata al progetto Supabase corretto eseguire

```sh
supabase functions deploy whatsapp-campaign-lead --no-verify-jwt
```

**Mantenere `--no-verify-jwt` a ogni deploy.** Senza questa opzione il gateway rifiuta il Bearer del gestionale prima che la funzione possa verificarlo.

## Accesso dal CRM

In `src/App.tsx` la voce “Campagne WhatsApp” apre il gestionale in una nuova scheda per il solo amministratore titolare. Il gestionale mantiene la propria autenticazione. In Impostazioni → Collegamento al CRM si possono controllare gli eventi in coda, inviati e in errore.
