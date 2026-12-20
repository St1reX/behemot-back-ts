const security = [{ cookieAuth: [] }];
const reportResponse = {
    200: {
        description: 'Raport XLSX: INFO, WARNING, ERROR oraz Katalog pojazdów, Marki, Modele, Generacje i Źródła pojazdów. Może zawierać błędy rekordów lub informację o przerwaniu przebiegu. Zatwierdzone zapisy nie są cofane.',
        headers: { 'Content-Disposition': { schema: { type: 'string' } } },
        content: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } } },
    },
    401: { description: 'Brak sesji.' },
    403: { description: 'Brak wymaganych uprawnień.' },
};

const optimaReportResponse = {
    ...reportResponse,
    200: { ...reportResponse[200], description: 'Raport Optimy XLSX: INFO, WARNING, ERROR; wartości przed/po, cena brutto PLN, waga kg i wymiary cm.' },
    404: { description: 'Brak gotowego raportu Optimy.' },
};
const importCounts = {
    type: 'object', required: ['created', 'updated', 'existing', 'skipped', 'conflict', 'error'],
    properties: Object.fromEntries(['created', 'updated', 'existing', 'skipped', 'conflict', 'error']
        .map((key) => [key, { type: 'integer', minimum: 0 }])),
};

const streamResponses = {
    200: {
        description: 'Strumień postępu NDJSON. Kod 200 nie oznacza zakończenia bez błędów; sprawdź complete.summary oraz raport. W etapie vehicles liczniki processed/total dotyczą wpisów katalogu pojazdów; w updating i reporting dotyczą produktów. Counts zawsze dotyczą produktów. Complete zawiera liczbę produktów i importId do pobrania raportu po finalizacji XLSX.',
        content: { 'application/x-ndjson': { schema: { $ref: '#/components/schemas/ProductImportEvent' } } },
    },
    401: { description: 'Brak sesji.' }, 403: { description: 'Brak wymaganych uprawnień.' },
    409: { description: 'Trwa synchronizacja Bolmy lub Optimy.' },
    422: { description: 'Brak potwierdzenia lub nieprawidłowe dane.' },
};

const configurationRequired = ['id', 'name', 'engine', 'isConfigured'];
const configurationProperties = {
    id: { type: 'string' }, name: { type: 'string' }, engine: { type: 'string' },
    isConfigured: { type: 'boolean' },
};

module.exports = {
    tags: [{ name: 'Imports', description: 'Import katalogu produktów z zewnętrznych źródeł.' }],
    schemas: {
        OptimaConfiguration: {
            type: 'object', required: [...configurationRequired, 'priceList', 'priceType', 'currency'],
            properties: { ...configurationProperties, id: { type: 'string', enum: ['optima'] },
                priceList: { type: 'integer', enum: [5] }, priceType: { type: 'string', enum: ['brutto'] },
                currency: { type: 'string', enum: ['PLN'] } },
        },
        ProductImportEvent: {
            oneOf: [
                { type: 'object', required: ['type', 'stage', 'total', 'processed', 'counts'], properties: {
                    type: { type: 'string', enum: ['progress'] }, stage: { type: 'string', enum: ['loading', 'vehicles', 'updating', 'reporting'] },
                    total: { type: 'integer', minimum: 0 }, processed: { type: 'integer', minimum: 0 }, counts: importCounts,
                } },
                { type: 'object', required: ['type', 'importId', 'total', 'processed', 'summary'], properties: {
                    type: { type: 'string', enum: ['complete'] }, importId: { type: 'string', format: 'uuid' },
                    total: { type: 'integer', minimum: 0 }, processed: { type: 'integer', minimum: 0 },
                    summary: { type: 'object', required: ['completed', 'startedAt', 'finishedAt', 'counts'], properties: {
                        completed: { type: 'boolean' }, startedAt: { type: 'string', format: 'date-time' },
                        finishedAt: { type: 'string', format: 'date-time' }, counts: importCounts, fatalError: { type: 'string' },
                    } },
                } },
                { type: 'object', required: ['type'], properties: { type: { type: 'string', enum: ['heartbeat'] } } },
                { type: 'object', required: ['type', 'message'], properties: {
                    type: { type: 'string', enum: ['error'] }, message: { type: 'string' },
                } },
            ],
        },
        BolmaConfiguration: {
            type: 'object', required: [...configurationRequired, 'sslEnabled'],
            properties: { ...configurationProperties, id: { type: 'string', enum: ['bolma'] },
                sslEnabled: { type: 'boolean' } },
        },
    },
    paths: {
        '/imports/optima/configuration': {
            get: {
                tags: ['Imports'], summary: 'Konfiguracja importu Optimy bez danych dostępowych', security,
                description: 'Wymaga INTEGRATION:READ. Odczytuje konfigurację bez łączenia się z bazą Optimy.',
                responses: {
                    200: { description: 'Konfiguracja.', content: { 'application/json': { schema: { $ref: '#/components/schemas/OptimaConfiguration' } } } },
                    401: { description: 'Brak sesji.' }, 403: { description: 'Brak uprawnień.' },
                },
            },
        },
        '/imports/optima/products': {
            post: {
                tags: ['Imports'], summary: 'Synchronizacja danych Optimy z postępem NDJSON', security,
                description: 'Wymaga INTEGRATION:READ, INTEGRATION:UPDATE, PRODUCT:UPDATE. Aktualizuje wyłącznie istniejące aktywne legacy o importowanej wersji treści i SKU z aktywnego katalogu Bolmy. Dopasowanie po Twr_Kod; cennik 5, brutto PLN; nazwa, waga i wymiary. Nie tworzy produktów. Puste pola i zera nie nadpisują danych. Każdy produkt z audytem w osobnej transakcji Serializable. Wspólna blokada z Bolmą. Odpowiedź to obiekty JSON rozdzielone znakiem nowej linii: progress, heartbeat, complete lub error. Brak automatycznego ponawiania. Complete pojawia się po zapisaniu XLSX i zawiera importId do pobrania konkretnego raportu. Przy completed=false raport zawiera powód przerwania. Rozłączenie zatrzymuje pracę przed następnym produktem i finalizuje raport. Reverse proxy musi wyłączyć buforowanie strumienia.',
                requestBody: { required: true, content: { 'application/json': { schema: {
                    type: 'object', additionalProperties: false, required: ['confirmed'],
                    properties: { confirmed: { type: 'boolean', enum: [true] } },
                } } } },
                responses: { ...streamResponses, 400: { description: 'Brak konfiguracji Optimy.' } },
            },
        },
        '/imports/optima/products/report/latest': {
            get: {
                tags: ['Imports'], summary: 'Pobranie najnowszego gotowego raportu Optimy', security,
                description: 'Wymaga INTEGRATION:READ. Katalog uploads/imports/optima; wybór według czasu modyfikacji XLSX.',
                responses: optimaReportResponse,
            },
        },
        '/imports/optima/products/report/{importId}': {
            get: {
                tags: ['Imports'], summary: 'Pobranie raportu konkretnego przebiegu Optimy', security,
                description: 'Wymaga INTEGRATION:READ. importId pochodzi z komunikatu complete strumienia.',
                parameters: [{ name: 'importId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
                responses: { ...optimaReportResponse, 422: { description: 'Nieprawidłowy identyfikator przebiegu.' } },
            },
        },
        '/imports/optima/status': {
            get: {
                tags: ['Imports'], summary: 'Sprawdzenie połączenia z bazą Optimy', security,
                description: 'Dostępne dla zalogowanego użytkownika. Wykonuje SELECT 1 przez istniejącą pulę SQL Server. Nie zwraca konfiguracji ani szczegółów błędów połączenia.',
                responses: {
                    200: { description: 'Baza dostępna.', content: { 'application/json': { schema: {
                        type: 'object', properties: { status: { type: 'string', enum: ['ok'] }, components: {
                            type: 'object', properties: { database: { type: 'string', enum: ['ok'] } },
                        } },
                    } } } },
                    503: { description: 'Baza niedostępna lub brak konfiguracji.', content: { 'application/json': { schema: {
                        type: 'object', properties: { status: { type: 'string', enum: ['error'] }, components: {
                            type: 'object', properties: { database: { type: 'string', enum: ['error'] } },
                        } },
                    } } } },
                    401: { description: 'Brak sesji.' },
                },
            },
        },
        '/imports/bolma/status': {
            get: {
                tags: ['Imports'], summary: 'Sprawdzenie połączenia z katalogiem Bolmy', security,
                description: 'Dostępne dla zalogowanego użytkownika, również w kafelku pulpitu.',
                responses: {
                    200: { description: 'Baza dostępna.', content: { 'application/json': { schema: {
                        type: 'object', properties: { status: { type: 'string', enum: ['ok'] }, components: {
                            type: 'object', properties: { database: { type: 'string', enum: ['ok'] } },
                        } },
                    } } } },
                    503: { description: 'Baza niedostępna.', content: { 'application/json': { schema: {
                        type: 'object', properties: { status: { type: 'string', enum: ['error'] }, components: {
                            type: 'object', properties: { database: { type: 'string', enum: ['error'] } },
                        } },
                    } } } },
                    401: { description: 'Brak sesji.' },
                },
            },
        },
        '/imports/bolma/configuration': {
            get: {
                tags: ['Imports'], summary: 'Konfiguracja katalogu Bolmy bez danych dostępowych', security,
                description: 'Wymaga INTEGRATION:READ. Nie sprawdza dostępności MySQL.',
                responses: {
                    200: { description: 'Konfiguracja.', content: { 'application/json': { schema: { $ref: '#/components/schemas/BolmaConfiguration' } } } },
                    401: { description: 'Brak sesji.' }, 403: { description: 'Brak INTEGRATION:READ.' },
                },
            },
        },
        '/imports/bolma/products': {
            post: {
                tags: ['Imports'], summary: 'Synchronizacja pojazdów i produktów Bolmy z postępem NDJSON', security,
                description: 'Wymaga wszystkich uprawnień: INTEGRATION:READ, INTEGRATION:UPDATE, PRODUCT:CREATE, PRODUCT:UPDATE, CAR_BRAND:CREATE, CAR_MODEL:CREATE, CAR_GENERATION:CREATE. Najpierw uzupełnia brakujące marki, modele i generacje ze stałego katalogu w jednej transakcji Serializable z audytem. Błąd tego etapu wycofuje jego zapisy i blokuje import produktów. Po zatwierdzeniu odświeża słowniki dopasowań. Grupuje aktywne wpisy po SKU. Tworzy produkt legacy z danymi wspólnymi z najwyższego ID, wszystkimi wpisami Bolmy i ich dopasowaniami. W istniejących legacy uzupełnia tylko pustą nazwę oraz brakującą długość i wagę. Osobna transakcja i wynik raportu dla każdego SKU, audyt na koncie użytkownika. Brak kolejki i automatycznych ponowień. Każde potwierdzone żądanie rozpoczyna nowy przebieg. Raporty pozostają we wspólnym katalogu uploads/imports/bolma. Odpowiedź jest strumieniem NDJSON: loading, vehicles, updating, reporting; heartbeat co 15 sekund. Complete następuje po zapisaniu XLSX i zawiera importId do pobrania konkretnego raportu. Przy completed=false raport zawiera powód przerwania. Rozłączenie zatrzymuje import przed kolejnym rekordem i finalizuje raport.',
                requestBody: { required: true, content: { 'application/json': { schema: {
                    type: 'object', additionalProperties: false, required: ['confirmed'],
                    properties: { confirmed: { type: 'boolean', enum: [true] } },
                } } } },
                responses: streamResponses,
            },
        },
        '/imports/bolma/products/report/{importId}': {
            get: {
                tags: ['Imports'], summary: 'Pobranie raportu konkretnego przebiegu Bolmy', security,
                description: 'Wymaga INTEGRATION:READ. importId pochodzi z komunikatu complete strumienia.',
                parameters: [{ name: 'importId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
                responses: { ...reportResponse, 404: { description: 'Brak gotowego raportu Bolmy.' }, 422: { description: 'Nieprawidłowy identyfikator przebiegu.' } },
            },
        },
        '/imports/bolma/products/report/latest': {
            get: {
                tags: ['Imports'], summary: 'Pobranie najnowszego raportu importu Bolmy', security,
                description: 'Wymaga INTEGRATION:READ. Zwraca najnowszy gotowy plik XLSX z uploads/imports/bolma według daty modyfikacji, niezależnie od autora importu. Pomija katalogi, dzienniki JSONL i pliki w trakcie zapisu. Pliki nie są publicznymi uploadami.',
                responses: { ...reportResponse, 404: { description: 'Brak gotowych raportów importu Bolmy.' } },
            },
        },
    },
};
