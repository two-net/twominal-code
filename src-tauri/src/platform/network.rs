//! Whether this computer has a network at all (SRS REL-3).

use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};

/// Addresses that are reserved for documentation (RFC 5737 and RFC 3849), so
/// nobody has them. They are as far away as any server.
const FAR: [(SocketAddr, SocketAddr); 2] = [
    (
        SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
        SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1)), 9),
    ),
    (
        SocketAddr::new(std::net::IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0),
        SocketAddr::new(
            std::net::IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1)),
            9,
        ),
    ),
];

/// Whether the system has a route to `far`. To connect a UDP socket only looks
/// for one: nothing is sent (SEC-3).
fn has_route(from: SocketAddr, far: SocketAddr) -> bool {
    UdpSocket::bind(from).is_ok_and(|socket| socket.connect(far).is_ok())
}

/// Whether there is a way to the internet, as far as the system knows. It does
/// not say whether a server answers.
#[tauri::command]
pub fn network_online() -> bool {
    FAR.into_iter().any(|(from, far)| has_route(from, far))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_a_route_and_sends_nothing() {
        // Whoever is on this computer can be reached without a network.
        let there = UdpSocket::bind("127.0.0.1:0").unwrap();
        there.set_nonblocking(true).unwrap();
        let from = "127.0.0.1:0".parse().unwrap();
        assert!(has_route(from, there.local_addr().unwrap()));
        assert_eq!(
            there.recv(&mut [0; 8]).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        // What the system refuses is no route: here an address of the other kind.
        assert!(!has_route(from, FAR[1].1));
    }
}
