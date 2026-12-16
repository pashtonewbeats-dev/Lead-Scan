<?php
/* Public MCP server (Streamable HTTP, no sessions, no sign-in).
   Read-only product information: no database, no user or lead data. */

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id');
header('Cache-Control: no-store');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') { http_response_code(204); exit; }
if ($method !== 'POST') { header('Allow: POST, OPTIONS'); http_response_code(405); exit; }

$tools = [
    'get_product_info' => [
        'description' => 'What ExpoZentra Leads does, who it is for and what is needed to sign in.',
        'text' => 'ExpoZentra Leads is a lead-capture application for event exhibitors and organizers. '
            . 'It scans visitor badges (QR and barcode), reads business cards, supports manual entry and NFC contact cards, '
            . 'works offline and synchronizes later. Works in desktop browsers, Android and iOS. '
            . 'Sign-in needs an ExpoZentra portal account and an event or booth set up for lead capture.',
    ],
    'get_support_contact' => [
        'description' => 'How to contact ExpoZentra support and where to read the terms and privacy policy.',
        'text' => "Email: info@expozentra.com\nContact page: https://expozentra.com/contact\n"
            . "Terms of use: https://expozentra.com/terms\nPrivacy: https://expozentra.com/privacy",
    ],
];

function reply($id, $key, $value) {
    header('Content-Type: application/json');
    echo json_encode(['jsonrpc' => '2.0', 'id' => $id, $key => $value], JSON_UNESCAPED_SLASHES);
    exit;
}

$raw = file_get_contents('php://input', false, null, 0, 16384);
$req = json_decode($raw, true);
if (!is_array($req) || !isset($req['method']) || !is_string($req['method'])) {
    http_response_code(400);
    reply(null, 'error', ['code' => -32600, 'message' => 'Invalid request']);
}
if (!array_key_exists('id', $req)) { http_response_code(202); exit; }   // a notification: nothing to answer

$id = $req['id'];
$params = is_array($req['params'] ?? null) ? $req['params'] : [];

switch ($req['method']) {
    case 'initialize':
        $known = ['2025-06-18', '2025-03-26', '2024-11-05'];
        $asked = $params['protocolVersion'] ?? '';
        reply($id, 'result', [
            'protocolVersion' => in_array($asked, $known, true) ? $asked : $known[0],
            'capabilities' => ['tools' => new stdClass()],
            'serverInfo' => ['name' => 'expozentra-lead-scanning', 'version' => '1.0.0'],
        ]);
    case 'ping':
        reply($id, 'result', new stdClass());
    case 'tools/list':
        $list = [];
        foreach ($tools as $name => $t) {
            $list[] = [
                'name' => $name,
                'description' => $t['description'],
                'inputSchema' => ['type' => 'object', 'properties' => new stdClass()],
                'annotations' => ['readOnlyHint' => true],
            ];
        }
        reply($id, 'result', ['tools' => $list]);
    case 'tools/call':
        $name = $params['name'] ?? '';
        if (!is_string($name) || !isset($tools[$name])) reply($id, 'error', ['code' => -32602, 'message' => 'Unknown tool']);
        reply($id, 'result', ['content' => [['type' => 'text', 'text' => $tools[$name]['text']]]]);
    default:
        reply($id, 'error', ['code' => -32601, 'message' => 'Method not found']);
}
