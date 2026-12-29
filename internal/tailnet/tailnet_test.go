package tailnet

import "testing"

func TestParseKeepsOnlyOwnDevices(t *testing.T) {
	n, err := parse([]byte(`{
		"BackendState": "Running",
		"Self": {"DNSName": "MD.tail1.ts.net.", "UserID": 1, "TailscaleIPs": ["100.1.1.1"]},
		"Peer": {
			"a": {"DNSName": "mac.tail1.ts.net.", "OS": "macOS", "UserID": 1, "Online": true},
			"b": {"DNSName": "friend.tail1.ts.net.", "UserID": 2, "Online": true},
			"c": {"DNSName": "server.tail1.ts.net.", "UserID": 1, "Tags": ["tag:x"], "Online": true}
		},
		"User": {"1": {"LoginName": "me@github"}, "2": {"LoginName": "friend@github"}},
		"CertDomains": ["md.tail1.ts.net"]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	if n.Owner != "me@github" || n.Host != "md.tail1.ts.net" || !n.HTTPS {
		t.Errorf("self = %+v", n)
	}
	if len(n.Peers) != 1 || n.Peers[0] != (Peer{Host: "mac.tail1.ts.net", OS: "macOS", Online: true}) {
		t.Errorf("peers = %+v", n.Peers)
	}
}

func TestParseSaysWhatIsMissing(t *testing.T) {
	for status, want := range map[string]error{
		`{"BackendState": "Stopped", "Self": {}}`:          ErrStopped,
		`{"BackendState": "NeedsLogin", "Self": {}}`:       ErrSignedOut,
		`{"BackendState": "NeedsMachineAuth", "Self": {}}`: ErrUnapproved,
		`{"BackendState": "Starting", "Self": {}}`:         ErrStarting,
		`{"BackendState": "Running", "Self": {"DNSName": "a.b.", "UserID": 1, "Tags": ["tag:x"]}, "User": {"1": {"LoginName": "me"}}}`: ErrTagged,
		`{"BackendState": "Running", "Self": {"UserID": 1}, "User": {"1": {"LoginName": "me"}}}`:                                       ErrNoDNS,
	} {
		if _, err := parse([]byte(status)); err != want {
			t.Errorf("%s: %v, want %v", status, err, want)
		}
	}
}
