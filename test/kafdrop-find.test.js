import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import puppeteer from 'puppeteer';
import { createCli, messageUrl, search } from '../kafdrop-find.js';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../kafdrop-find.js', import.meta.url));
const literal = `O'Reilly says "hello" [contains(text(), '')]`;
const requests = [];
let browser;
let server;
let baseUrl;

function parse(args) {
    return createCli(args).exitProcess(false).showHelpOnFail(false)
        .fail((message, error) => { throw error ?? new Error(message); }).parseSync();
}

function escapeHtml(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

before(async () => {
    server = createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        if (!url.pathname.endsWith('/messages')) {
            response.writeHead(404).end();
            return;
        }
        const topic = decodeURIComponent(url.pathname.split('/').at(-2));
        const partition = Number(url.searchParams.get('partition'));
        const offset = Number(url.searchParams.get('offset'));
        const count = Number(url.searchParams.get('count'));
        requests.push({ topic, partition, offset, count, format: url.searchParams.get('format'), path: url.pathname });
        if (topic === 'error') {
            response.writeHead(503).end('Unavailable');
            return;
        }
        if (topic === 'login') {
            response.end('<form>Sign in</form>');
            return;
        }
        const first = topic === 'retained' ? 150 : 0;
        const last = topic === 'empty' ? 0 : 205;
        let messages = '';
        let emitted = 0;
        for (let value = Math.max(first, offset); value < last && emitted < count; value++) {
            if (topic === 'compacted' && value % 2 === 0) continue;
            emitted++;
            // Both layouts occur in Kafdrop. Offset extraction must use its label.
            const partitionLabel = value % 2 ? `<span>Partition:</span> ${partition} &nbsp;` : '';
            const data = topic === 'malformed' ? '<span>Offset:</span> unknown' : `<span>Offset:</span> ${value} &nbsp;`;
            messages += `<div class="message-detail">${partitionLabel}${data}<span>Key:</span> 999
                <div><a>toggle</a><pre class="message-body">${escapeHtml(`${literal} offset=${value}`)}</pre></div></div>`;
        }
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<span id="firstOffset">${first}</span><span id="lastOffset">${last}</span>${messages}`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/kafdrop/`;
    browser = await puppeteer.launch();
});

after(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
});

async function run(args = [], expectedError) {
    const context = await browser.createBrowserContext();
    const output = [];
    let closed = false;
    const settings = parse([literal, '-u', baseUrl, '-t', 'events', ...args]);
    const operation = search(settings, {
        output: (line) => output.push(line),
        launch: async () => ({
            newPage: () => context.newPage(),
            close: async () => { closed = true; await context.close(); }
        })
    });
    if (expectedError) await assert.rejects(operation, expectedError);
    else await operation;
    assert.equal(closed, true, 'the browser must close on success and failure');
    return output;
}

function offsets(output) {
    return output.map((line) => Number(line.match(/^----- \d+:(\d+)/)[1]));
}

test('help and no arguments exit without launching a browser', async () => {
    for (const args of [[], ['--help']]) {
        const result = await exec(process.execPath, [script, ...args], {
            env: { ...process.env, PUPPETEER_EXECUTABLE_PATH: 'missing-browser' }
        });
        assert.match(result.stdout + result.stderr, /text-to-search/);
    }
});

test('invalid arguments fail before opening a browser', () => {
    for (const args of [[], [''], ['find', '-p', '-1'], ['find', '-c', '0'], ['find', '-a', '0'],
        ['find', '-s', '1.5'], ['find', '-e', 'NaN'], ['find', '-s', '9007199254740992'],
        ['find', '-s', '2', '-e', '3'], ['find', '-u', 'not-a-url'], ['find', '-u', 'file:///tmp'],
        ['find', '--unknown'], ['find', 'extra']]) {
        assert.throws(() => parse(args), undefined, JSON.stringify(args));
    }
    assert.equal(parse(['123']).textToSearch, '123');
});

test('URLs preserve context paths and encode topic and format', () => {
    const url = new URL(messageUrl({ kafkaUrl: baseUrl, topic: 'a/b & c', format: 'AVRO & x' }, 2, 42, 1));
    assert.equal(decodeURIComponent(url.pathname), '/kafdrop/topic/a/b & c/messages');
    assert.equal(url.searchParams.get('format'), 'AVRO & x');
    assert.equal(url.searchParams.get('count'), '1');
});

test('backward batches respect maxCount, match literal quotes, and do not duplicate results', async () => {
    requests.length = 0;
    const output = await run(['-c', '105']);
    assert.deepEqual(offsets(output), Array.from({ length: 105 }, (_, index) => 204 - index));
    assert.deepEqual(requests.map(({ offset, count }) => [offset, count]), [[0, 1], [105, 100], [100, 5]]);
    for (const line of output) {
        assert.ok(line.includes(literal));
        const url = new URL(line.split('\n')[0].split(' ')[2]);
        assert.equal(url.searchParams.get('count'), '1');
        assert.equal(Number(url.searchParams.get('offset')), offsets([line])[0]);
    }
});

test('explicit offsets include endOffset zero and override maxCount', async () => {
    assert.deepEqual(offsets(await run(['-s', '3', '-e', '0', '-c', '1'])), [2, 1, 0]);
    assert.deepEqual(offsets(await run(['-s', '0'])), []);
    assert.deepEqual(offsets(await run(['-s', '4', '-e', '4'])), []);
});

test('start-only and end-only bounds use the documented defaults', async () => {
    assert.deepEqual(offsets(await run(['-s', '8', '-c', '3'])), [7, 6, 5]);
    assert.deepEqual(offsets(await run(['-e', '202', '-c', '1'])), [204, 203, 202]);
});

test('empty and retained partitions respect broker bounds', async () => {
    assert.deepEqual(await run(['-t', 'empty']), []);
    assert.deepEqual(offsets(await run(['-t', 'retained', '-s', '999'])),
        Array.from({ length: 55 }, (_, index) => 204 - index));
    assert.deepEqual(await run(['-t', 'retained', '-s', '10']), []);
});

test('compacted offset gaps do not cause out-of-range matches or duplicates', async () => {
    assert.deepEqual(offsets(await run(['-t', 'compacted', '-c', '105'])),
        Array.from({ length: 52 }, (_, index) => 203 - index * 2));
});

test('allPartitions ignores partition and offsets and preserves message format', async () => {
    requests.length = 0;
    const output = await run(['-a', '2', '-p', '9', '-s', '1', '-e', '9', '-c', '2', '-f', 'AVRO']);
    assert.deepEqual(output.map((line) => line.match(/^----- (\d+:\d+)/)[1]), ['0:204', '0:203', '1:204', '1:203']);
    assert.ok(requests.every((request) => request.format === 'AVRO'));
});

test('HTTP errors, login pages, and malformed messages fail and release browser resources', async () => {
    await run(['-t', 'error'], /HTTP 503/);
    await run(['-t', 'login'], /Cannot read offset bounds/);
    await run(['-t', 'malformed'], /Cannot read the offset/);
});

test('CLI prints search results and returns a failing exit status on server errors', async () => {
    const result = await exec(process.execPath, [script, literal, '-u', baseUrl, '-c', '1']);
    assert.match(result.stdout, /^----- 0:204 /);
    await assert.rejects(exec(process.execPath, [script, literal, '-u', baseUrl, '-t', 'error']), (error) => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, /HTTP 503/);
        return true;
    });
});
