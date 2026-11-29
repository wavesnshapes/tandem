const rooms = [
  { name: 'Pier room', price: 120 },
  { name: 'Garden room', price: 95 },
  { name: 'Attic room', price: 80 },
];

export default function Rooms() {
  return (
    <section id="rooms" className="mx-auto grid max-w-4xl gap-6 px-6 pb-16 md:grid-cols-3">
      {rooms.map((room) => (
        <article key={room.name} className="rounded-xl bg-white p-6 shadow">
          <h2 className="text-xl font-semibold">{room.name}</h2>
          <p className="mt-2 text-slate-600">From {room.price} per night</p>
        </article>
      ))}
    </section>
  );
}
